import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseArgs, serveBanner, serveOptions } from '../src/cli/main.ts'
import { openDatabase } from '../src/server/db.ts'
import { normalizeBasePath, serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'
import { freePort } from './helpers/ports.ts'

// --origin and --base-path put boardd behind a reverse proxy on the same machine: outside requests reach the loopback
// listener, so /mcp there must be treated like any network listener.
const me = userInfo().username
const TOKEN = 'proxy-test-token'
const ORIGIN = 'https://lab.example'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function start(options: { origin?: string, basePath?: string, mcpToken?: string, uiDir?: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'reverse-proxy-'))
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const service = new BoardService(new Bench([]).options(db))
  const port = await freePort()
  const socketPath = join(dir, 'boardd.sock')
  const running = await serve(service, { port, socketPath, uiDir: null, ...options })
  cleanups.push(async () => {
    await running.close()
    service.modulesManager.stopAll()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { port, socketPath, prefix: normalizeBasePath(options.basePath) }
}

type Reply = { status: number, sessionId: string | null, body: string, json: any }

function post(target: { port: number } | { socketPath: string }, path: string, payload: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((done, fail) => {
    const req = request({
      ...('port' in target ? { host: '127.0.0.1', port: target.port } : { socketPath: target.socketPath }),
      method: 'POST',
      path,
      headers: { 'Content-Type': 'application/json', ...headers },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        let json: any = null
        try { json = body ? JSON.parse(body) : null } catch { json = null }
        const sid = res.headers['mcp-session-id']
        done({ status: res.statusCode ?? 0, sessionId: typeof sid === 'string' ? sid : null, body, json })
      })
    })
    req.on('error', fail)
    req.end(JSON.stringify(payload))
  })
}

const initialize = (clientName = 'proxy-test') => ({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-03-26', clientInfo: { name: clientName, version: '1.0' } },
})
const toolsList = { jsonrpc: '2.0', id: 2, method: 'tools/list' }

/** The Host headers a proxy may send: the public one it was asked for, or the upstream address it rewrote it to. */
function hostsFor(origin: string | undefined, port: number): string[] {
  return [...(origin ? [new URL(origin).host] : []), `127.0.0.1:${port}`]
}

const proxied: Array<{ name: string, origin?: string, basePath?: string }> = [
  { name: 'origin', origin: ORIGIN },
  { name: 'base path', basePath: '/lab' },
  { name: 'origin and base path', origin: ORIGIN, basePath: '/lab' },
]

describe('/mcp behind a reverse proxy', () => {
  for (const config of proxied) {
    it(`hides /mcp on loopback without BOARDS_MCP_TOKEN (${config.name})`, async () => {
      const env = await start({ origin: config.origin, basePath: config.basePath })
      for (const Host of hostsFor(config.origin, env.port)) {
        const reply = await post(env, `${env.prefix}/mcp`, initialize(), { Host })
        expect(reply.status, Host).toBe(404)
        expect(reply.sessionId).toBeNull()
      }
      // The page and API are still served through the proxy.
      expect((await fetch(`http://127.0.0.1:${env.port}${env.prefix}/api/state`)).status).toBe(200)
      // Local agents keep the Unix socket.
      expect((await post({ socketPath: env.socketPath }, '/mcp', initialize())).status).toBe(200)
    }, 20_000)

    it(`requires the Bearer token on loopback when BOARDS_MCP_TOKEN is set (${config.name})`, async () => {
      const env = await start({ origin: config.origin, basePath: config.basePath, mcpToken: TOKEN })
      for (const Host of hostsFor(config.origin, env.port)) {
        const missing = await post(env, `${env.prefix}/mcp`, initialize(), { Host })
        expect(missing.status, Host).toBe(401)
        const wrong = await post(env, `${env.prefix}/mcp`, initialize(), { Host, Authorization: 'Bearer wrong-token' })
        expect(wrong.status, Host).toBe(401)
        const init = await post(env, `${env.prefix}/mcp`, initialize(), { Host, Authorization: `Bearer ${TOKEN}` })
        expect(init.status, Host).toBe(200)
        expect(init.sessionId).toBeTruthy()
        const list = await post(env, `${env.prefix}/mcp`, toolsList, { Host, Authorization: `Bearer ${TOKEN}`, 'Mcp-Session-Id': init.sessionId! })
        expect(list.status).toBe(200)
        expect(list.json.result.tools.map((tool: { name: string }) => tool.name)).toContain('board_list')
      }
      const unix = await post({ socketPath: env.socketPath }, '/mcp', initialize())
      expect(unix.status).toBe(200)
      expect(unix.sessionId).toBeTruthy()
    }, 20_000)
  }

  it('keeps loopback /mcp open without a token when no proxy option is set', async () => {
    const env = await start({})
    const init = await post(env, '/mcp', initialize(), { Host: `127.0.0.1:${env.port}` })
    expect(init.status).toBe(200)
    expect(init.sessionId).toBeTruthy()
    expect((await post({ socketPath: env.socketPath }, '/mcp', initialize())).status).toBe(200)
  }, 20_000)

  it('does not give a session through the proxy the user running boardd as owner', async () => {
    const env = await start({ origin: ORIGIN, basePath: '/lab', mcpToken: TOKEN })
    const auth = { Host: 'lab.example', Authorization: `Bearer ${TOKEN}` }
    const whoAmI = async (headers: Record<string, string>) => {
      const init = await post(env, '/lab/mcp', initialize('owner-test'), { ...auth, ...headers })
      expect(init.status).toBe(200)
      const list = await post(env, '/lab/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board_list', arguments: {} } },
        { ...auth, ...headers, 'Mcp-Session-Id': init.sessionId! })
      return list.json.result.structuredContent.you as string
    }
    const anonymous = await whoAmI({})
    expect(anonymous).toMatch(/^agent:owner-test\/[0-9a-f]{8}$/)
    expect(anonymous).not.toContain(`:${me}:`)
    expect(await whoAmI({ 'X-Boards-Holder': 'agent:codex/s1' })).toBe('agent:codex/s1')
    expect(await whoAmI({ 'X-Boards-User': 'alice' })).toMatch(/^agent:alice:owner-test\/[0-9a-f]{8}$/)
  }, 20_000)
})

describe('normalizeBasePath', () => {
  const accepted: Array<[string, string]> = [
    ['', ''],
    ['/', ''],
    ['/lab', '/lab'],
    ['/lab/', '/lab'],
    ['/a/b', '/a/b'],
    ['/实验', '/%E5%AE%9E%E9%AA%8C'],
  ]
  for (const [input, expected] of accepted) {
    it(`accepts ${JSON.stringify(input)} as ${JSON.stringify(expected)}`, () => {
      expect(normalizeBasePath(input)).toBe(expected)
    })
  }
  const refused = ['/a b', 'lab', '//x', '/lab//', '/a/../b', '/a/./b', '/a/%2e%2e/b', '/a/%2E/b', '/a?x', '/a#x', '/a\\b', '/a\tb']
  for (const input of refused) {
    it(`refuses ${JSON.stringify(input)}`, () => {
      expect(() => normalizeBasePath(input)).toThrow(/base path/)
    })
  }

  it('serves the page and API below a non-ASCII base path', async () => {
    const env = await start({ basePath: '/实验' })
    const state = await fetch(`http://127.0.0.1:${env.port}/实验/api/state`)
    expect(state.status).toBe(200)
    expect(await state.json()).toHaveProperty('boards')
    const redirect = await fetch(`http://127.0.0.1:${env.port}/实验`, { redirect: 'manual' })
    expect(redirect.status).toBe(308)
    expect(redirect.headers.get('location')).toBe('/%E5%AE%9E%E9%AA%8C/')
    expect((await fetch(`http://127.0.0.1:${env.port}/api/state`)).status).toBe(404)
  }, 20_000)
})

describe('serving below a base path', () => {
  it('serves nothing outside the base path, not even a path that only begins with it', async () => {
    const uiDir = mkdtempSync(join(tmpdir(), 'reverse-proxy-ui-'))
    cleanups.push(async () => rmSync(uiDir, { recursive: true, force: true }))
    writeFileSync(join(uiDir, 'index.html'), '<main>BoardLab</main>')
    const env = await start({ basePath: '/lab', uiDir })
    const status = async (path: string) => (await fetch(`http://127.0.0.1:${env.port}${path}`)).status
    expect(await status('/lab/index.html')).toBe(200)
    expect(await status('/lab/api/state')).toBe(200)
    for (const path of ['/labindex.html', '/lab-old/index.html', '/index.html', '/api/state']) expect(await status(path), path).toBe(404)
  }, 20_000)

  it('startBoardd serves below the base path and takes requests for the public origin it was given', async () => {
    const { startBoardd } = await import('../src/server/main.ts')
    const stateDir = mkdtempSync(join(tmpdir(), 'reverse-proxy-boardd-'))
    const port = await freePort()
    const boardd = await startBoardd({ stateDir, port, origin: ORIGIN, basePath: '/lab', uiDir: null, modulesDir: null, updateDriver: null })
    cleanups.push(async () => {
      await boardd.close()
      rmSync(stateDir, { recursive: true, force: true })
    })
    expect((await fetch(`http://127.0.0.1:${port}/lab/api/state`)).status).toBe(200)
    expect((await fetch(`http://127.0.0.1:${port}/api/state`)).status).toBe(404)
    // The proxy forwards the public Host and Origin; an empty lock request gets as far as the API's own check.
    expect((await post({ port }, '/lab/api/lock', {}, { Host: 'lab.example', Origin: ORIGIN })).status).toBe(400)
    expect((await post({ port }, '/lab/api/lock', {}, { Host: 'evil.test', Origin: ORIGIN })).status).toBe(403)
    expect((await post({ port }, '/lab/api/lock', {}, { Host: 'lab.example', Origin: 'https://evil.test' })).status).toBe(403)
  }, 20_000)
})

describe('CLI addresses with a base path', () => {
  it('prints the page address below the base path when boardd starts', () => {
    expect(serveBanner(['127.0.0.1', '100.64.0.1'], 38127, '/lab', '/state/boardd.sock', true))
      .toBe('boardd 已启动：http://127.0.0.1:38127/lab/  http://100.64.0.1:38127/lab/  socket /state/boardd.sock')
    expect(serveBanner(['127.0.0.1'], 38127, '', '/state/boardd.sock', false))
      .toBe('boardd 已启动：http://127.0.0.1:38127/  socket /state/boardd.sock（网页未构建）')
  })

  it('hands the --origin, --base-path, --frontend, --port and --host of `boards serve` to boardd', () => {
    const { flags } = parseArgs(['serve', '--origin', ORIGIN, '--base-path', '/lab', '--frontend', 'ui-plain', '--port', '4000', '--host', '10.0.0.2, 10.0.0.3'])
    expect(serveOptions(flags, '/state', null)).toEqual({
      stateDir: '/state', port: 4000, hosts: ['10.0.0.2', '10.0.0.3'], origin: ORIGIN, basePath: '/lab', uiDir: null, frontend: 'ui-plain',
    })
  })

  // `--disable-warning=ExperimentalWarning`: the CLI reaches `node:sqlite`, whose own experimental notice on some Node
  // builds is not a message from boardd, and the assertion below is about boardd's.
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', resolve('dist/cli.js'), ...args], { encoding: 'utf8' })

  it('puts --base-path into the HTTP address of `boards mcp config` and says the token is needed', () => {
    const run = cli('mcp', 'config', '--port', '38127', '--base-path', '/lab/')
    expect(run.status).toBe(0)
    const parsed = JSON.parse(run.stdout)
    expect(parsed.streamableHttp.mcpServers.boardlab).toEqual({ type: 'http', url: 'http://127.0.0.1:38127/lab/mcp' })
    expect(parsed.stdio.mcpServers.boardlab).toEqual({ type: 'stdio', command: 'boards', args: ['mcp'] })
    expect(run.stderr).toContain('BOARDS_MCP_TOKEN')

    const root = cli('mcp', 'config', '--port', '38127', '--base-path', '/')
    expect(JSON.parse(root.stdout).streamableHttp.mcpServers.boardlab.url).toBe('http://127.0.0.1:38127/mcp')
    expect(root.stderr).toBe('')

    const encoded = cli('mcp', 'config', '--port', '38127', '--base-path', '/实验')
    expect(JSON.parse(encoded.stdout).streamableHttp.mcpServers.boardlab.url).toBe('http://127.0.0.1:38127/%E5%AE%9E%E9%AA%8C/mcp')

    const invalid = cli('mcp', 'config', '--base-path', 'lab')
    expect(invalid.status).not.toBe(0)
    expect(invalid.stderr).toContain('base path')
  }, 20_000)

  it('says in the usage text that /mcp behind a proxy needs BOARDS_MCP_TOKEN', () => {
    const help = cli('--help')
    expect(help.stdout).toMatch(/mcp config .*--base-path/)
    expect(help.stdout).toMatch(/--base-path.*\n.*BOARDS_MCP_TOKEN/)
  })
})
