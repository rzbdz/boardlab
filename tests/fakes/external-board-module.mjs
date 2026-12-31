// A strict `external-boards` module serving one board, `ext-s1`, on its IPC socket. It answers only the routes of the
// external-boards protocol, 404 for anything else, checks the lease token like a real lab would, and records every
// call (method, path, holder header, token and body) so a test can read them back from `GET /calls`.
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'

const dataDir = process.env.BOARDS_MODULE_DATA_DIR
mkdirSync(dataDir, { recursive: true })
const socket = `${dataDir}/external.sock`
const BOARD = 'ext-s1'
const LINES = ['boot 1', 'boot 2']
// The protocol's permissions; `--no-steal` serves a board that refuses being stolen, `--no-permissions` one without
// `permissions` (a module that predates them, and accepts a steal), `--disconnected` a lab whose peer is offline.
const STEAL = !process.argv.includes('--no-steal')
const PERMISSIONS = !process.argv.includes('--no-permissions')
const CONNECTED = !process.argv.includes('--disconnected')

const calls = []
const streams = new Set()
let lease = null
let waiters = []
let issued = 0

const board = () => ({
  name: BOARD, product: 'fake-k1', soc: 'k1', mode: 'normal',
  chips: [{ die: 'die0', online: true, downloadUsbPath: '2-1.4' }],
  lease: lease && { id: `lease-${lease.n}`, holder: lease.holder, purpose: lease.purpose, startedAt: '2026-01-01T00:00:00.000Z', status: 'held' },
  waiters: waiters.map(holder => ({ id: `wait-${holder}`, holder, purpose: '排队', queuedAt: '2026-01-01T00:00:00.000Z' })),
  remote: {
    peerLabel: 'Fake Lab', remoteSlot: 1, connected: CONNECTED, canReset: true, canFastboot: true,
    ...PERMISSIONS && { permissions: { consoleRead: true, control: true, ramBoot: true, flash: true, steal: STEAL } },
  },
})

const json = (response, status, value) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}
const fail = (response, status, code, error) => json(response, status, { error, code })
const changed = () => { for (const stream of streams) stream.write('event: changed\ndata: {}\n\n') }
const grant = (holder, purpose) => {
  lease = { n: ++issued, holder, purpose, token: `token-${issued}` }
  waiters = waiters.filter(item => item !== holder)
  changed()
  return { lease: board().lease, token: lease.token, gateToken: `gate-${issued}`, queued: null }
}
const read = request => new Promise(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => resolve(text ? JSON.parse(text) : null))
})

/** The lease holder's own call: right holder and right token. */
const holds = body => lease !== null && body?.board === BOARD && body.holder === lease.holder && body.token === lease.token

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://module')
  const body = request.method === 'POST' ? await read(request) : null
  if (request.method === 'GET' && url.pathname === '/calls') return json(response, 200, calls)
  const holder = request.headers['x-boards-holder']
  calls.push({ method: request.method, path: request.url, holder: typeof holder === 'string' ? holder : null, token: body?.token ?? null, body })

  if (request.method === 'GET') {
    if (url.pathname === '/boards') return json(response, 200, { boards: [board()] })
    if (url.pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      streams.add(response)
      response.on('close', () => streams.delete(response))
      return
    }
    const known = url.searchParams.get('board') === BOARD && (url.searchParams.get('die') ?? 'die0') === 'die0'
    const reads = ['/boards/log', '/boards/fastboot/status', '/boards/console'].includes(url.pathname)
    if (reads && !known) return fail(response, 404, 'not-found', `没有 ${url.searchParams.get('board')}.${url.searchParams.get('die')}`)
    if (url.pathname === '/boards/log') return json(response, 200, { lines: LINES.slice(-Number(url.searchParams.get('lines'))) })
    if (url.pathname === '/boards/fastboot/status') {
      return json(response, 200, { board: BOARD, die: 'die0', present: true, usbPath: '2-1.4', usbId: '361c:1001', serial: 'sn-1', product: 'fake-k1' })
    }
    if (url.pathname === '/boards/console') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(`event: history\ndata: ${JSON.stringify(LINES)}\n\n`)
      return
    }
  }

  if (request.method === 'POST' && body?.board === BOARD) {
    if (url.pathname === '/boards/lock') {
      if (!lease || lease.holder === body.holder) return json(response, 200, grant(body.holder, body.purpose))
      if (body.queue === 'none') return fail(response, 423, 'locked', `${BOARD} 正被 ${lease.holder} 使用`)
      if (!waiters.includes(body.holder)) waiters.push(body.holder)
      changed()
      return json(response, 200, { lease: null, token: null, gateToken: null, queued: { position: waiters.indexOf(body.holder) + 1 } })
    }
    if (url.pathname === '/boards/unqueue') {
      if (!waiters.includes(body.holder)) return fail(response, 404, 'not-found', `${body.holder} 没有在排队`)
      waiters = waiters.filter(item => item !== body.holder)
      changed()
      return json(response, 200, { ok: true })
    }
    if (url.pathname === '/boards/steal') {
      if (!STEAL) return fail(response, 403, 'forbidden', '这块板不允许抢锁')
      if (lease?.holder === body.holder) return fail(response, 409, 'conflict', '你已经持有这把锁')
      return json(response, 200, grant(body.holder, body.purpose))
    }
    const controls = ['/boards/unlock', '/boards/reset', '/boards/fastboot', '/boards/send']
    if (controls.includes(url.pathname)) {
      if (!holds(body)) return fail(response, 423, 'locked', '锁令牌不对')
      if (url.pathname === '/boards/unlock') {
        lease = null
        changed()
      }
      if (url.pathname === '/boards/send') return json(response, 200, { output: `echo:${body.text}`, matched: Boolean(body.wait) })
      return json(response, 200, { ok: true })
    }
  }
  return fail(response, 404, undefined, `没有这个接口：${request.method} ${url.pathname}`)
})

server.listen(socket, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: socket } }) + '\n')
})
