import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const socket = process.env.BOARDS_MODULE_DATA_DIR + '/boardctrl.sock'
mkdirSync(dirname(socket), { recursive: true })
const board = {
  name: 'fake-boardctrl-s1', slot: null, serial: null, product: 'fake-k1', baseMac: null, soc: 'k1', notes: null,
  source: 'remote', mode: 'normal', lastSeenAt: new Date().toISOString(),
  chips: [{ die: 'die0', serialPath: 'fake-boardctrl:s1', alias: null, online: true, usbId: null, downloadUsbPath: '2-1.4', gateError: null }],
  lease: null, waiters: [], lab: null, remote: { moduleId: 'fake-boardctrl', peerLabel: 'Fake Boardctrl', remoteSlot: 1 },
}
const json = (response, value, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}
const read = request => new Promise(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => resolve(text ? JSON.parse(text) : {}))
})
const server = createServer(async (request, response) => {
  if (request.url === '/boards' && request.method === 'GET') return json(response, { boards: [board] })
  if (request.url === '/events' && request.method === 'GET') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
    response.write('event: changed\ndata: {}\n\n')
    return
  }
  if (request.url?.startsWith('/boards/console') && request.method === 'GET') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
    response.write('event: history\ndata: ["fake boot"]\n\n')
    return
  }
  if (request.method !== 'POST') return json(response, { error: 'not found' }, 404)
  const body = await read(request)
  if (request.url === '/boards/lock') return json(response, { lease: { id: 'fake-lease', board: body.board, holder: body.holder, purpose: body.purpose, startedAt: new Date().toISOString(), status: 'held' }, token: 'fake-token', gateToken: 'fake-gate', queued: null })
  if (request.url === '/boards/unlock' || request.url === '/boards/reset' || request.url === '/boards/fastboot') return json(response, { ok: true })
  if (request.url === '/boards/send') return json(response, { output: 'fake output', matched: false })
  if (request.url === '/boards/log') return json(response, { lines: ['fake boot'] })
  if (request.url === '/boards/fastboot/status') return json(response, { board: body.board, die: body.die ?? 'die0', present: true, usbPath: '2-1.4', usbId: null, serial: null, product: 'fake-k1' })
  return json(response, { output: 'fake output' })
})
server.listen(socket, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: socket } }) + '\n')
})
