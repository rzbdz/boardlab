// A console-backend module with one online port, `fake-console`. It answers only the console-backend routes, 404 for
// anything else, and keeps the input gates and the text it was sent so a test can read them from `GET /state`.
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const socket = process.env.BOARDS_MODULE_DATA_DIR + '/console.sock'
mkdirSync(dirname(socket), { recursive: true })
const aliases = new Set(['fake-console'])
const gates = new Map()
const input = []
const json = (response, value, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}
const read = request => new Promise(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => resolve(text ? JSON.parse(text) : {}))
})
const sse = response => {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
  return (event, value) => response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)
}
const server = createServer(async (request, response) => {
  if (request.url === '/state' && request.method === 'GET') return json(response, { gates: Object.fromEntries(gates), input })
  if (request.url === '/console/events' && request.method === 'GET') {
    const write = sse(response)
    write('online', { aliases: [...aliases] })
    const timer = setInterval(() => write('online', { aliases: [...aliases] }), 100)
    response.on('close', () => clearInterval(timer))
    return
  }
  if (request.url?.startsWith('/console/stream?') && request.method === 'GET') {
    const write = sse(response)
    write('hello', { alias: 'fake-console', device: '/dev/fake', baud: 115200, transport: 'fake-serial-mux' })
    write('history', ['fake serial boot'])
    return
  }
  if (request.method !== 'POST') return json(response, { error: 'not found' }, 404)
  const body = await read(request)
  if (request.url === '/console/start') return json(response, { alias: body.alias })
  if (request.url === '/console/stop') return json(response, { ok: true })
  if (request.url === '/console/stop-all') return json(response, { stopped: [...aliases] })
  if (request.url === '/console/gate') {
    if (body.gate) gates.set(body.alias, body.gate)
    else gates.delete(body.alias)
    return json(response, { ok: true })
  }
  if (request.url === '/console/send') {
    input.push({ alias: body.alias, text: Buffer.from(body.dataBase64, 'base64').toString('utf8'), token: body.token })
    return json(response, { ok: true })
  }
  return json(response, { error: 'not found' }, 404)
})
server.listen(socket, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: socket } }) + '\n')
})
