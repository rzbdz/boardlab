import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardsClient } from '../src/shared/client.ts'
import { isPerson } from '../src/shared/holder.ts'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { buildHistoryEntries } from '../src/ui/features/history/historyModel.ts'
import { getBoardRowMeta, holderOn } from '../src/ui/features/boards/boardState.ts'
import { Bench } from './fakes/bench.ts'
import { mcpPost } from './helpers/mcp-env.ts'
import { freePort } from './helpers/ports.ts'

// Agents that reach boardd through the Unix socket or loopback without an owner work for the user running it.
const me = userInfo().username
const sha = (token: string) => createHash('sha256').update(token).digest('hex')

let dir: string
const running: Array<() => Promise<void>> = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boards-identity-')) })
afterEach(async () => {
  while (running.length) await running.pop()!()
  rmSync(dir, { recursive: true, force: true })
})

/** boardd on the fake bench in `dir`: two boards on fake power slots; the same directory starts it again. */
async function start(options: { hosts?: string[], mcpToken?: string } = {}) {
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const svc = new BoardService(new Bench([]).options(db, { modulesDir: join(dir, 'modules') }))
  if (!svc.boards().length) {
    for (const slot of [1, 2]) {
      svc.saveSlot('user:troy', { slot, module: 'fake-power', config: { resetEntity: `switch.board_${slot}_reset`, fastbootEntity: `button.board_${slot}_fastboot` } })
    }
    svc.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260' }] })
    svc.addBoard('user:troy', { name: 'pico', slot: 2, product: 'k3-pico-itx', chips: [{ serialPath: '/dev/ttyUSB2', alias: 'pico' }] })
  }
  const port = await freePort()
  const socketPath = join(dir, 'boardd.sock')
  const server = await serve(svc, { port, socketPath, uiDir: null, hosts: options.hosts, mcpToken: options.mcpToken })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await server.close()
    svc.modulesManager.stopAll()
    db.close()
  }
  running.push(close)
  return { db, svc, socketPath, port, baseUrl: `http://127.0.0.1:${port}`, close }
}

const as = (socketPath: string, holder: string) => new BoardsClient(socketPath, holder)

async function mcpSession(baseUrl: string, headers: Record<string, string>, clientName = 'identity-test') {
  const init = await mcpPost(baseUrl, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: clientName, version: '1.0' } },
  }, headers)
  expect(init.status).toBe(200)
  const sid = init.sessionId!
  let id = 1
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await mcpPost(baseUrl, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, { ...headers, 'Mcp-Session-Id': sid })
    expect(res.status).toBe(200)
    return res.json.result as { isError?: boolean, content: Array<{ text: string }>, structuredContent: any }
  }
  return { call, you: async () => (await call('board_list', {})).structuredContent.you as string }
}

/** The real CLI against the boardd in this process, so it must not block the event loop while it runs. */
function cli(args: string[]): Promise<{ status: number | null, stdout: string, stderr: string }> {
  const child = spawn(process.execPath, [resolve('dist/cli.js'), ...args, '--state-dir', dir], {
    env: { PATH: process.env.PATH ?? '', HOME: dir, USER: me },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  return new Promise((done, fail) => {
    child.on('error', fail)
    child.on('close', status => done({ status, stdout, stderr }))
  })
}

describe('holders kept by an older boardd', () => {
  it('renames held leases and queue entries once, so old spellings, old tokens and MCP still find them', async () => {
    const first = await start()
    const lin = await first.svc.lock('pico', 'user:lin', '跑回归')
    const insertLease = first.db.prepare(`INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status, gate_token, ended_at, end_reason)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    insertLease.run('old-done', 'com260', 'claude:done', '早就结束', sha('done-token'), '2026-12-01T00:00:00Z', 'released', null, '2026-12-01T01:00:00Z', '主动释放')
    insertLease.run('old-held', 'com260', 'claude:abc', '旧会话', sha('old-token'), '2026-12-29T00:00:00Z', 'held', 'gate-old', null, null)
    const insertWaiter = first.db.prepare('INSERT INTO lease_waiters(id, board, holder, purpose, queued_at) VALUES(?, ?, ?, ?, ?)')
    insertWaiter.run('w-first', 'pico', 'claude:w1', '等旧会话', '2026-12-29T00:01:00Z')
    insertWaiter.run('w-twice', 'pico', `agent:${me}:claude/w1`, '同一个 agent 又排了一次', '2026-12-29T00:02:00Z')
    insertWaiter.run('w-codex', 'pico', 'codex:q2', '等 codex', '2026-12-29T00:03:00Z')
    first.db.prepare(`INSERT INTO actions(at, actor, board, kind, detail, ok, message) VALUES('2026-12-29T00:00:00Z', 'claude:abc', 'com260', 'lock', '旧会话', 1, NULL)`).run()
    writeFileSync(join(dir, 'cli-tokens.json'), JSON.stringify({ 'claude:abc com260': 'old-token' }))
    await first.close()

    const second = await start()
    const held = second.db.prepare(`SELECT id, holder, token_hash, gate_token FROM leases WHERE status='held' AND board='com260'`).get()
    expect(held).toEqual({ id: 'old-held', holder: `agent:${me}:claude/abc`, token_hash: sha('old-token'), gate_token: 'gate-old' })
    expect(second.db.prepare(`SELECT holder FROM leases WHERE id='old-done'`).get()).toEqual({ holder: 'claude:done' })
    expect(second.db.prepare(`SELECT actor FROM actions WHERE detail='旧会话'`).get()).toEqual({ actor: 'claude:abc' })
    expect(second.svc.board('pico').waiters.map(w => [w.id, w.holder])).toEqual([
      ['w-first', `agent:${me}:claude/w1`],
      ['w-codex', `agent:${me}:codex/q2`],
    ])

    // Starting again changes nothing more.
    await second.close()
    const third = await start()
    expect(third.svc.board('com260').lease).toMatchObject({ id: 'old-held', holder: `agent:${me}:claude/abc` })
    expect(third.svc.board('pico').waiters.map(w => w.id)).toEqual(['w-first', 'w-codex'])

    // The CLI finds the token it saved under the old spelling, under another spelling of the same holder, and moves it.
    const reset = await cli(['reset', 'com260', '--as', 'agent:claude/abc'])
    expect(reset.status, reset.stderr).toBe(0)
    expect(reset.stdout).toContain('com260 已复位')
    expect(JSON.parse(readFileSync(join(dir, 'cli-tokens.json'), 'utf8'))).toEqual({ [`agent:${me}:claude/abc com260`]: 'old-token' })

    // The old spelling with the old token, then the old spelling asking again.
    const old = as(third.socketPath, 'claude:abc')
    await old.reset('com260', 'old-token')
    const again = await old.lock('com260', '旧会话')
    expect(again.lease).toMatchObject({ id: 'old-held', holder: `agent:${me}:claude/abc` })
    expect(again.gateToken).toBe('gate-old')

    // By name through MCP: the session is handed the same lease and can release it.
    const session = await mcpSession(third.baseUrl, { 'X-Boards-Holder': 'claude:abc' })
    expect(await session.you()).toBe(`agent:${me}:claude/abc`)
    const locked = await session.call('board_lock', { board: 'com260', purpose: '旧会话' })
    expect(locked.isError).toBeUndefined()
    expect(locked.structuredContent.lease).toMatchObject({ id: 'old-held', holder: `agent:${me}:claude/abc` })
    expect((await session.call('board_unlock', { board: 'com260' })).isError).toBeUndefined()
    expect(third.svc.board('com260').lease).toBeNull()

    // The queue: the old codex spelling leaves, then the old claude entry is granted and used under its old spelling.
    await as(third.socketPath, 'codex:q2').unqueue('pico')
    third.svc.unlock('pico', { holder: 'user:lin', token: lin.token })
    expect(third.svc.board('pico').lease!.holder).toBe(`agent:${me}:claude/w1`)
    expect(third.svc.board('pico').waiters).toEqual([])
    const waiter = as(third.socketPath, 'claude:w1')
    const granted = await waiter.lock('pico', '等旧会话')
    await waiter.reset('pico', granted.token)
    await waiter.unlock('pico', granted.token)
    expect(third.svc.board('pico').lease).toBeNull()
  }, 30_000)
})

describe('spellings of one holder', () => {
  it('lock, queue, unqueue and unlock as the same holder', async () => {
    const env = await start()
    const first = await as(env.socketPath, 'claude:x').lock('com260', '调试')
    const second = await as(env.socketPath, 'agent:claude/x').lock('com260', '调试')
    expect(second.lease!.id).toBe(first.lease!.id)
    await expect(as(env.socketPath, 'agent:claude/x').reset('com260', first.token)).rejects.toMatchObject({ status: 423 })
    await as(env.socketPath, `agent:${me}:claude/x`).unlock('com260', second.token)
    expect(env.svc.board('com260').lease).toBeNull()

    await env.svc.lock('pico', 'user:lin', '跑回归')
    expect((await as(env.socketPath, 'claude:q').lock('pico', '排队', 'join')).queued).toEqual({ position: 1 })
    expect((await as(env.socketPath, 'agent:claude/q').lock('pico', '排队', 'join')).queued).toEqual({ position: 1 })
    expect(env.svc.board('pico').waiters.map(w => w.holder)).toEqual([`agent:${me}:claude/q`])
    await as(env.socketPath, `agent:${me}:claude/q`).unqueue('pico')
    expect(env.svc.board('pico').waiters).toEqual([])
  })

  it('refuses an unknown prefix with the correct form, on every entry point', async () => {
    const env = await start()
    const correct = /持有人格式不对：gemini:x（不认识的前缀 gemini:）。人用 user:<名字>，agent 用 agent:<主人>:<客户端>\/<会话>/
    await expect(as(env.socketPath, 'gemini:x').state()).rejects.toMatchObject({ status: 400, code: 'invalid', message: expect.stringMatching(correct) })
    await expect(as(env.socketPath, 'USER:x').lock('com260', '调试')).rejects.toMatchObject({ status: 400 })
    const init = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { 'X-Boards-Holder': 'gemini:x' })
    expect(init.status).toBe(400)
    expect(init.json.error.message).toMatch(correct)
    const run = await cli(['list', '--as', 'gemini:x'])
    expect(run.status).not.toBe(0)
    expect(run.stderr).toMatch(correct)
    const stdio = await cli(['mcp', '--as', 'gemini:x'])
    expect(stdio.status).not.toBe(0)
    expect(stdio.stderr).toMatch(/--as 持有人格式不对：gemini:x/)
    expect(env.svc.board('com260').lease).toBeNull()
  }, 30_000)
})

describe('MCP identity', () => {
  it('is never a person, whatever X-Boards-Holder says', async () => {
    const env = await start()
    const session = await mcpSession(env.baseUrl, { 'X-Boards-Holder': 'user:x' }, 'pretender')
    const you = await session.you()
    expect(you).toMatch(new RegExp(`^agent:${me}:pretender/[0-9a-f]{8}$`))
    const locked = await session.call('board_lock', { board: 'com260', purpose: '冒充' })
    expect(locked.structuredContent.lease.holder).toBe(you)
    expect(isPerson(env.svc.board('com260').lease!.holder)).toBe(false)
    // Without its token nobody, not even the same name, may act on the lease; only people are matched by name.
    expect(() => env.svc.authorize('com260', { holder: you })).toThrow(/正被/)
    await expect(env.svc.stealTarget('com260', you, '想抢')).rejects.toThrow(/只有人可以抢锁/)
    // A spelling that only looks like a person is an agent too.
    const lookalike = await mcpSession(env.baseUrl, { 'X-Boards-Holder': 'agent:user:x' })
    expect(await lookalike.you()).toBe('agent:user:x')
  })

  it('takes a network client owner from X-Boards-User and otherwise leaves it out', async () => {
    const env = await start({ hosts: ['127.0.0.2'], mcpToken: 'secret' })
    const network = `http://127.0.0.2:${env.port}`
    const auth = { Authorization: 'Bearer secret' }
    expect(await (await mcpSession(network, { ...auth, 'X-Boards-User': 'alice', 'X-Boards-Holder': 'agent:codex/s1' })).you()).toBe('agent:alice:codex/s1')
    expect(await (await mcpSession(network, { ...auth, 'X-Boards-Holder': 'claude:s2' })).you()).toBe('agent:claude/s2')
    expect(await (await mcpSession(network, { ...auth, 'X-Boards-User': 'a b', 'X-Boards-Holder': 'agent:codex/s3' })).you()).toBe('agent:codex/s3')
    expect(await (await mcpSession(network, { ...auth, 'X-Boards-Holder': 'user:x' }, 'net')).you()).toMatch(/^agent:net\/[0-9a-f]{8}$/)
    expect(await (await mcpSession(network, { ...auth, 'X-Boards-User': 'alice' }, 'net')).you()).toMatch(/^agent:alice:net\/[0-9a-f]{8}$/)
    // Loopback assumes the user running boardd unless the client names its person.
    expect(await (await mcpSession(env.baseUrl, { 'X-Boards-Holder': 'agent:codex/s4' })).you()).toBe(`agent:${me}:codex/s4`)
    expect(await (await mcpSession(env.baseUrl, { 'X-Boards-User': 'alice', 'X-Boards-Holder': 'agent:codex/s5' })).you()).toBe('agent:alice:codex/s5')
  })
})

describe('four actors on one board', () => {
  it('stay apart in locks, queue, history and on the page', async () => {
    const env = await start()
    // a and a's agent come from another host, in the form the peer module gives them on the host.
    const four = ['user:b', 'agent:b:codex/s1', 'user:a@lab~n_1~tk_1', 'agent:a:codex/s2@lab~n_1~tk_1']
    const [b, bAgent, a, aAgent] = four.map(holder => as(env.socketPath, holder))

    const first = await b!.lock('com260', 'b 调试')
    for (const [client, purpose] of [[bAgent, 'b 的 codex 跑测试'], [a, 'a 远端看日志'], [aAgent, 'a 的 codex 远端复位']] as const) {
      expect((await client!.lock('com260', purpose, 'join')).queued).not.toBeNull()
    }
    const board = env.svc.board('com260')
    expect([board.lease!.holder, ...board.waiters.map(w => w.holder)]).toEqual(four)
    const labels = [board.lease!.holder, ...board.waiters.map(w => w.holder)].map(holder => holderOn(board, holder, 'user:b').label)
    expect(labels).toEqual(['你', '你的 codex', 'a（lab）', 'a 的 codex（lab）'])
    expect(getBoardRowMeta(board, env.svc.state(four[2]!).slots, four[2]!).stateLabel).toBe('b 在用，你排第 2 位')

    // Each one acts when its turn comes, then hands the board on.
    await b!.reset('com260', first.token)
    await b!.unlock('com260', first.token)
    for (const client of [bAgent, a, aAgent]) {
      const turn = await client!.lock('com260', '轮到了')
      await client!.reset('com260', turn.token)
      await client!.unlock('com260', turn.token)
    }
    expect(env.svc.board('com260').lease).toBeNull()

    const history = env.svc.history()
    for (const holder of four) {
      expect(history.leases.filter(lease => lease.holder === holder)).toHaveLength(1)
      expect(history.actions.filter(action => action.actor === holder).map(action => action.kind).sort()).toEqual(holder === 'user:b' ? ['lock', 'reset', 'unlock'] : ['lock', 'queue', 'reset', 'unlock'])
    }
    const entries = buildHistoryEntries({ ...history, actions: history.actions.filter(action => four.includes(action.actor)) }, 'user:b')
    const actors = new Map(entries.map(entry => [entry.actorKey, entry.actorLabel]))
    expect(actors.size).toBe(4)
    expect([...actors.values()].sort()).toEqual(['a 的 codex（lab）', 'a（lab）', '你', '你的 codex'].sort())
    expect([...new Set(entries.filter(entry => entry.avatarKind === 'agent').map(entry => entry.actorLabel))].sort()).toEqual(['a 的 codex（lab）', '你的 codex'].sort())
  }, 30_000)
})
