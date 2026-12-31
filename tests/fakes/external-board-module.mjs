// A strict `external-boards` module serving one board, `ext-s1`, on its IPC socket. It answers only the routes of the
// external-boards protocol, 404 for anything else, checks the lease token like a real lab would, and records every
// call (method, path, holder header, token and body) so a test can read them back from `GET /calls` (with the process id); `POST /lab`
// changes the lease the way somebody using the lab directly would. Its lab state
// (lease, queue, tokens issued) is kept in the module's data directory, so it survives a restart like a real lab.
//
// When the queue moves on, the first waiter gets the lease and the module sends `lease-granted` with its token;
// `queue: 'wait'` is answered only then.
//
// `--wrap <prefix>` stands for a lab that knows only its own holders, `<prefix><holder>`: the module wraps every
// holder boardd sends before it reaches the lab, and unwraps every holder the lab reports before it reaches boardd.
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const dataDir = process.env.BOARDS_MODULE_DATA_DIR
mkdirSync(dataDir, { recursive: true })
const socket = `${dataDir}/external.sock`
const saved = `${dataDir}/lab.json`
const BOARD = 'ext-s1'
const LINES = ['boot 1', 'boot 2']
// The protocol's permissions; `--no-steal` serves a board that refuses being stolen, `--no-permissions` one without
// `permissions` (a module that predates them, and accepts a steal), `--disconnected` a lab whose peer is offline.
const STEAL = !process.argv.includes('--no-steal')
const PERMISSIONS = !process.argv.includes('--no-permissions')
const CONNECTED = !process.argv.includes('--disconnected')
const WRAP = process.argv.includes('--wrap') ? process.argv[process.argv.indexOf('--wrap') + 1] : ''

// The module's whole holder mapping: in on every request, out on everything it reports.
const toLab = holder => `${WRAP}${holder}`
const fromLab = holder => WRAP && holder.startsWith(WRAP) ? holder.slice(WRAP.length) : holder

const calls = []
const streams = new Set()
/** Requests with `queue: 'wait'`, answered when their holder gets the lease, by lab holder. */
const waiting = new Map()
// The lab: holders here are the lab's own (wrapped when `--wrap` is given).
let { lease, waiters, issued } = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : { lease: null, waiters: [], issued: 0 }
const save = () => writeFileSync(saved, JSON.stringify({ lease, waiters, issued }))

const leaseOut = () => lease && { id: `lease-${lease.n}`, holder: fromLab(lease.holder), purpose: lease.purpose, startedAt: '2026-01-01T00:00:00.000Z', status: 'held' }
const board = () => ({
  name: BOARD, product: 'fake-k1', soc: 'k1', mode: 'normal',
  chips: [{ die: 'die0', online: true, downloadUsbPath: '2-1.4' }],
  lease: leaseOut(),
  waiters: waiters.map(item => ({ id: `wait-${item.holder}`, holder: fromLab(item.holder), purpose: item.purpose, queuedAt: '2026-01-01T00:00:00.000Z' })),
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
const event = (name, data) => { for (const stream of streams) stream.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`) }
const changed = () => { save(); event('changed', {}) }
const grant = (holder, purpose) => {
  lease = { n: ++issued, holder, purpose, token: `token-${issued}` }
  waiters = waiters.filter(item => item.holder !== holder)
  changed()
  return { lease: leaseOut(), token: lease.token, gateToken: `gate-${issued}`, queued: null }
}
/** The lease is free: the first waiter gets it, with its token in `lease-granted`. */
const promote = () => {
  const next = waiters[0]
  if (lease || !next) return
  const res = grant(next.holder, next.purpose)
  event('lease-granted', { board: BOARD, holder: fromLab(next.holder), token: res.token })
  const parked = waiting.get(next.holder)
  waiting.delete(next.holder)
  if (parked) json(parked, 200, res)
}
const read = request => new Promise(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => resolve(text ? JSON.parse(text) : null))
})

/** The lease holder's own call: right holder and right token. */
const holds = body => lease !== null && body?.board === BOARD && toLab(body.holder) === lease.holder && body.token === lease.token

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://module')
  const body = request.method === 'POST' ? await read(request) : null
  if (request.method === 'GET' && url.pathname === '/calls') return json(response, 200, { pid: process.pid, calls })
  // The lab used directly, not through this module: `{ holder }` takes a new lease, `{ holder: null }` frees the board.
  if (request.method === 'POST' && url.pathname === '/lab') {
    if (body.holder) grant(toLab(body.holder), '在实验室直接用')
    else lease = null
    changed()
    return json(response, 200, { ok: true })
  }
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
    const who = toLab(String(body.holder))
    if (url.pathname === '/boards/lock') {
      if (!lease || lease.holder === who) return json(response, 200, grant(who, body.purpose))
      if (body.queue === 'none') return fail(response, 423, 'locked', `${BOARD} 正被 ${fromLab(lease.holder)} 使用`)
      if (!waiters.some(item => item.holder === who)) waiters.push({ holder: who, purpose: body.purpose })
      changed()
      if (body.queue === 'wait') {
        waiting.set(who, response)
        return
      }
      return json(response, 200, { lease: null, token: null, gateToken: null, queued: { position: waiters.findIndex(item => item.holder === who) + 1 } })
    }
    if (url.pathname === '/boards/unqueue') {
      if (!waiters.some(item => item.holder === who)) return fail(response, 404, 'not-found', `${body.holder} 没有在排队`)
      waiters = waiters.filter(item => item.holder !== who)
      changed()
      return json(response, 200, { ok: true })
    }
    if (url.pathname === '/boards/steal') {
      if (!STEAL) return fail(response, 403, 'forbidden', '这块板不允许抢锁')
      if (lease?.holder === who) return fail(response, 409, 'conflict', '你已经持有这把锁')
      const from = lease?.holder
      const res = grant(who, body.purpose)
      if (from) event('lease-stolen', { board: BOARD, from: fromLab(from), by: body.holder, reason: body.reason })
      return json(response, 200, res)
    }
    const controls = ['/boards/unlock', '/boards/reset', '/boards/fastboot', '/boards/send', '/boards/fastboot/command', '/boards/stage', '/boards/boot', '/boards/flash']
    if (controls.includes(url.pathname)) {
      if (!holds(body)) return fail(response, 423, 'locked', '锁令牌不对')
      if (url.pathname === '/boards/unlock') {
        lease = null
        changed()
        promote()
      }
      if (url.pathname === '/boards/send') return json(response, 200, { output: `echo:${body.text}`, matched: Boolean(body.wait) })
      if (['/boards/unlock', '/boards/reset', '/boards/fastboot'].includes(url.pathname)) return json(response, 200, { ok: true })
      return json(response, 200, { output: `ok:${url.pathname}` })
    }
  }
  return fail(response, 404, undefined, `没有这个接口：${request.method} ${url.pathname}`)
})

rmSync(socket, { force: true })
server.listen(socket, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: socket } }) + '\n')
})
