import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'
import { freePort } from './helpers/ports.ts'

// Request targets that the URL parser refuses or misreads must get an answer and leave boardd running. They are sent
// raw over a socket because Node's HTTP client refuses to send most of them.
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function start(basePath?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'request-targets-'))
  const uiDir = join(dir, 'ui')
  mkdirSync(uiDir)
  writeFileSync(join(uiDir, 'index.html'), '<main>BoardLab</main>')
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const service = new BoardService(new Bench([]).options(db))
  const port = await freePort()
  const socketPath = join(dir, 'boardd.sock')
  const running = await serve(service, { port, socketPath, uiDir, basePath })
  cleanups.push(async () => {
    await running.close()
    service.modulesManager.stopAll()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { tcp: { host: '127.0.0.1', port }, unix: { path: socketPath }, host: `127.0.0.1:${port}` }
}

/** The body of a chunked response, counted in bytes. */
function unchunk(data: Buffer): Buffer {
  const parts: Buffer[] = []
  for (let at = 0; ;) {
    const end = data.indexOf('\r\n', at)
    const size = end < 0 ? 0 : parseInt(data.subarray(at, end).toString(), 16)
    if (!size) return Buffer.concat(parts)
    parts.push(data.subarray(end + 2, end + 2 + size))
    at = end + 2 + size + 2
  }
}

type Reply = { status: number, location: string | null, body: string }

/** One raw HTTP/1.1 request; status 0 means the connection closed or stayed silent without a response. */
function raw(target: { host: string, port: number } | { path: string }, requestLine: string, host: string): Promise<Reply> {
  return new Promise(done => {
    const socket = connect(target)
    const chunks: Buffer[] = []
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
      const data = Buffer.concat(chunks)
      const split = data.indexOf('\r\n\r\n')
      const head = split < 0 ? data.toString() : data.subarray(0, split).toString()
      const body = split < 0 ? Buffer.alloc(0) : data.subarray(split + 4)
      const status = Number(head.match(/^HTTP\/1\.1 (\d{3})/)?.[1] ?? 0)
      const location = head.match(/\r\nlocation: ([^\r]*)/i)?.[1] ?? null
      done({ status, location, body: (/\r\ntransfer-encoding: chunked/i.test(head) ? unchunk(body) : body).toString('utf8') })
    }
    const timer = setTimeout(finish, 3000)
    socket.on('connect', () => socket.end(`${requestLine}\r\nHost: ${host}\r\nConnection: close\r\n\r\n`))
    socket.on('data', chunk => { chunks.push(chunk) })
    socket.on('error', finish)
    socket.on('close', finish)
  })
}

const BAD_TARGET = '请求地址不合法'
const BAD_ENCODING = '非法路径编码'

describe('request targets', () => {
  const plain: Array<[string, number, string]> = [
    // A leading // is a path, not a host: neither the API nor the page answers it.
    ['GET //[ HTTP/1.1', 404, 'not found'],
    ['GET //x/api/state HTTP/1.1', 404, 'not found'],
    ['GET http://[ HTTP/1.1', 400, BAD_TARGET],
    ['GET http://127.0.0.1/api/state HTTP/1.1', 400, BAD_TARGET],
    ['OPTIONS * HTTP/1.1', 400, BAD_TARGET],
    ['GET /api/modules/%/ui/x HTTP/1.1', 400, BAD_ENCODING],
    ['GET /api/modules/%E0%A4%A/proxy HTTP/1.1', 400, BAD_ENCODING],
  ]

  it.each(plain)('answers %s on a TCP listener and keeps running', async (line, status, error) => {
    const env = await start()
    const reply = await raw(env.tcp, line, env.host)
    expect(reply.status).toBe(status)
    expect(JSON.parse(reply.body).error).toBe(error)
    expect((await raw(env.tcp, 'GET /api/state HTTP/1.1', env.host)).status).toBe(200)
  }, 15_000)

  const unix: Array<[string, number, string]> = [
    ['GET //[ HTTP/1.1', 404, '没有这个接口'],
    ['GET http://[ HTTP/1.1', 400, BAD_TARGET],
    ['OPTIONS * HTTP/1.1', 400, BAD_TARGET],
    ['GET //x/api/state HTTP/1.1', 404, '没有这个接口'],
    ['GET //x/mcp HTTP/1.1', 404, '没有这个接口'],
    ['GET /api/modules/%/proxy HTTP/1.1', 400, BAD_ENCODING],
  ]

  it.each(unix)('answers %s on the Unix socket and keeps running', async (line, status, error) => {
    const env = await start()
    const reply = await raw(env.unix, line, 'boardd')
    expect(reply.status).toBe(status)
    expect(JSON.parse(reply.body).error).toBe(error)
    expect((await raw(env.unix, 'GET /api/state HTTP/1.1', 'boardd')).status).toBe(200)
  }, 15_000)

  const below: Array<[string, number, string | null]> = [
    ['GET //[ HTTP/1.1', 404, '没有这个地址'],
    ['OPTIONS * HTTP/1.1', 400, BAD_TARGET],
    ['GET /lab//[ HTTP/1.1', 404, 'not found'],
    ['GET //x/lab/api/state HTTP/1.1', 404, '没有这个地址'],
    ['GET //lab HTTP/1.1', 404, '没有这个地址'],
    ['GET /lab//evil.example HTTP/1.1', 404, 'not found'],
    ['GET /lab/api/modules/%/ui/x HTTP/1.1', 400, BAD_ENCODING],
    ['GET /lab HTTP/1.1', 308, null],
  ]

  it.each(below)('answers %s below a base path and keeps running', async (line, status, error) => {
    const env = await start('/lab')
    const reply = await raw(env.tcp, line, env.host)
    expect(reply.status).toBe(status)
    if (error) expect(JSON.parse(reply.body).error).toBe(error)
    else expect(reply.location).toBe('/lab/')
    expect((await raw(env.tcp, 'GET /lab/api/state HTTP/1.1', env.host)).status).toBe(200)
    expect((await raw(env.unix, 'GET //[ HTTP/1.1', 'boardd')).status).toBe(404)
    expect((await raw(env.unix, 'GET /api/state HTTP/1.1', 'boardd')).status).toBe(200)
  }, 15_000)
})
