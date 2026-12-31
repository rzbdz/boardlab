/**
 * Boards that `external-boards` modules contribute: every board boardd takes from a module is complete, a malformed
 * entry is skipped on its own, and a console backend's bad alias does not throw away its other aliases.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Board } from '../src/shared/types.ts'
import { openDatabase } from '../src/server/db.ts'
import { BoardService } from '../src/server/service.ts'
import { ExternalBoardBridge } from '../src/server/modules/external-bridge.ts'
import { ConsoleBackendBridge } from '../src/server/modules/console-bridge.ts'
import { parseExternalBoard, parseExternalBoards } from '../src/server/modules/external-protocol.ts'
import { getBoardRowMeta, groupBoards, holderOn } from '../src/ui/features/boards/boardState.ts'
import { Bench } from './fakes/bench.ts'
import { hubModule } from './helpers/hub.ts'

const REMOTE_PEER_DIR = hubModule('remote/peer')

const roots: string[] = []
const servers: Server[] = []
const streams: ServerResponse[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const stream of streams.splice(0)) stream.destroy()
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function serveBoards(boards: () => unknown): Promise<string> {
  const socket = join(tempDir('external-boards-'), 'module.sock')
  const server = createServer((request, response) => {
    if (request.url !== '/boards') { response.writeHead(404); response.end(); return }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(boards()))
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(socket, resolve))
  return socket
}

const NO_PERMISSIONS = { consoleRead: false, control: false, ramBoot: false, flash: false, steal: false }

/** Checks every field a consumer reads, with its type, so a board that passes cannot make a page or the CLI throw. */
function expectComplete(board: Board): void {
  const nullableString = (value: unknown) => value === null || typeof value === 'string'
  expect(typeof board.name === 'string' && board.name.length > 0).toBe(true)
  expect(board.slot === null || Number.isInteger(board.slot)).toBe(true)
  for (const key of ['serial', 'product', 'baseMac', 'soc', 'notes', 'lastSeenAt'] as const) expect(nullableString(board[key])).toBe(true)
  expect(board.source).toBe('remote')
  expect(['unknown', 'normal', 'resetting', 'fastboot']).toContain(board.mode)
  expect(Array.isArray(board.chips)).toBe(true)
  for (const chip of board.chips) {
    expect(chip.board).toBe(board.name)
    expect(typeof chip.die === 'string' && chip.die.length > 0).toBe(true)
    expect(typeof chip.baud).toBe('number')
    expect(typeof chip.online).toBe('boolean')
    for (const key of ['serialPath', 'alias', 'downloadUsbPath', 'usbId', 'lastSeenAt', 'gateError'] as const) expect(nullableString(chip[key])).toBe(true)
  }
  expect(Array.isArray(board.waiters)).toBe(true)
  for (const waiter of board.waiters) {
    expect(typeof waiter.holder === 'string' && waiter.holder.length > 0).toBe(true)
    expect(waiter.board).toBe(board.name)
  }
  if (board.lease !== null) {
    expect(typeof board.lease.holder === 'string' && board.lease.holder.length > 0).toBe(true)
    expect(board.lease.board).toBe(board.name)
    expect(typeof board.lease.purpose).toBe('string')
    expect(typeof board.lease.startedAt).toBe('string')
  }
  const remote = board.remote!
  expect(remote).toBeTruthy()
  for (const key of ['moduleId', 'peerId', 'peerLabel', 'remoteBoard'] as const) expect(typeof remote[key]).toBe('string')
  expect(remote.remoteSlot === null || Number.isInteger(remote.remoteSlot)).toBe(true)
  for (const key of ['connected', 'canReset', 'canFastboot'] as const) expect(typeof remote[key]).toBe('boolean')
  for (const key of Object.keys(NO_PERMISSIONS) as Array<keyof typeof NO_PERMISSIONS>) expect(typeof remote.permissions[key]).toBe('boolean')
}

/** Runs the helpers the boards page uses to draw a card and its group. */
function renderCards(boards: Board[], you: string): void {
  for (const group of groupBoards(boards)) {
    for (const board of group.boards) {
      getBoardRowMeta(board, [], you)
      if (board.lease) holderOn(board, board.lease.holder, you)
      for (const waiter of board.waiters) holderOn(board, waiter.holder, you)
    }
  }
}

describe('parseExternalBoard: repairs', () => {
  it('completes a board that sends only its name', () => {
    expect(parseExternalBoard({ name: 'only-name' })).toEqual({
      name: 'only-name', slot: null, serial: null, product: null, baseMac: null, soc: null, notes: null,
      source: 'remote', mode: 'unknown', chips: [], lease: null, waiters: [], lastSeenAt: null,
      remote: {
        moduleId: '', peerId: '', peerLabel: '', remoteBoard: 'only-name', remoteSlot: null,
        connected: false, canReset: false, canFastboot: false, permissions: NO_PERMISSIONS,
      },
    })
  })

  it.each([
    ['slot as a string', { slot: '3' }, { slot: null }],
    ['slot as a fraction', { slot: 1.5 }, { slot: null }],
    ['serial as a number', { serial: 42 }, { serial: null }],
    ['product as an object', { product: { a: 1 } }, { product: null }],
    ['unknown mode', { mode: 'flying' }, { mode: 'unknown' }],
    ['source set by the module', { source: 'scan' }, { source: 'remote' }],
    ['chips null', { chips: null }, { chips: [] }],
    ['waiters null', { waiters: null }, { waiters: [] }],
    ['lease null', { lease: null }, { lease: null }],
  ])('repairs %s', (_label, fields, expected) => {
    expect(parseExternalBoard({ name: 'b', ...fields })).toMatchObject(expected)
  })

  it('completes chips and skips only the bad ones', () => {
    const board = parseExternalBoard({
      name: 'b',
      chips: [
        { die: 'die0', online: true, baud: 921600, board: 'other' },
        { die: '' },
        'die1',
        null,
        { die: 'die0', online: true },
        { die: 'die1', online: 'yes', baud: -1, serialPath: 7 },
      ],
    })!
    expect(board.chips).toEqual([
      { board: 'b', die: 'die0', serialPath: null, baud: 921600, alias: null, downloadUsbPath: null, usbId: null, lastSeenAt: null, online: true, gateError: null },
      { board: 'b', die: 'die1', serialPath: null, baud: 115200, alias: null, downloadUsbPath: null, usbId: null, lastSeenAt: null, online: false, gateError: null },
    ])
  })

  it('completes waiters and skips only the ones without a holder', () => {
    const board = parseExternalBoard({ name: 'b', waiters: [{ holder: 'user:ann' }, { purpose: 'x' }, 3, { holder: '' }, { holder: 'agent:bob/cli', purpose: 'p', queuedAt: 't' }] })!
    expect(board.waiters).toEqual([
      { id: '', board: 'b', holder: 'user:ann', purpose: '', queuedAt: '' },
      { id: '', board: 'b', holder: 'agent:bob/cli', purpose: 'p', queuedAt: 't' },
    ])
  })

  it('drops a lease token a module sends inside the lease or a waiter', () => {
    const board = parseExternalBoard({
      name: 'b', lease: { holder: 'user:troy', token: 'lease-secret', gateToken: 'gate-secret' }, waiters: [{ holder: 'user:ann', token: 'waiter-secret' }],
    })!
    expect(board.lease).not.toHaveProperty('token')
    expect(board.lease).not.toHaveProperty('gateToken')
    expect(board.waiters[0]).not.toHaveProperty('token')
    expect(JSON.stringify(board)).not.toContain('secret')
  })

  it('completes a lease that sends only its holder', () => {
    expect(parseExternalBoard({ name: 'b', lease: { holder: 'user:troy' } })!.lease).toEqual({
      id: '', board: 'b', holder: 'user:troy', purpose: '', startedAt: '', status: 'held', endedAt: null, endReason: null,
    })
  })

  it('never grants a remote flag the module did not send as true', () => {
    const remote = parseExternalBoard({
      name: 'b',
      remote: { peerLabel: 'lab', remoteSlot: '1', connected: 1, canReset: 'true', canFastboot: true, permissions: { control: true, flash: 'yes', steal: 1 } },
    })!.remote
    expect(remote).toEqual({
      moduleId: '', peerId: '', peerLabel: 'lab', remoteBoard: 'b', remoteSlot: null,
      connected: false, canReset: false, canFastboot: true,
      permissions: { ...NO_PERMISSIONS, control: true },
    })
  })

  it('reads permissions that are not an object as none', () => {
    expect(parseExternalBoard({ name: 'b', remote: { connected: true, permissions: null } })!.remote!.permissions).toEqual(NO_PERMISSIONS)
  })

  it('keeps fields boardd does not know', () => {
    const board = parseExternalBoard({ name: 'b', lab: null, extra: { a: 1 }, chips: [{ die: 'd', note: 'x' }] }) as unknown as Record<string, unknown>
    expect(board.lab).toBeNull()
    expect(board.extra).toEqual({ a: 1 })
    expect((board.chips as Array<Record<string, unknown>>)[0]!.note).toBe('x')
  })
})

describe('parseExternalBoard: skips', () => {
  it.each([
    ['not an object', 'board'],
    ['null', null],
    ['an array', [{ name: 'b' }]],
    ['no name', { chips: [] }],
    ['an empty name', { name: '' }],
    ['a numeric name', { name: 7 }],
    ['chips not an array', { name: 'b', chips: 'die0' }],
    ['chips an object', { name: 'b', chips: { die: 'die0' } }],
    ['waiters not an array', { name: 'b', waiters: {} }],
    ['a lease without holder', { name: 'b', lease: { purpose: 'x' } }],
    ['a lease with an empty holder', { name: 'b', lease: { holder: '' } }],
    ['a lease that is not an object', { name: 'b', lease: 'user:troy' }],
    ['a remote that is not an object', { name: 'b', remote: 'peer' }],
  ])('skips a board with %s', (_label, value) => {
    expect(parseExternalBoard(value)).toBeNull()
  })
})

describe('parseExternalBoards', () => {
  it('returns null when the response is not a board list', () => {
    expect(parseExternalBoards(null)).toBeNull()
    expect(parseExternalBoards('boards')).toBeNull()
    expect(parseExternalBoards({ boards: null })).toBeNull()
    expect(parseExternalBoards({ boards: { name: 'b' } })).toBeNull()
  })

  it('keeps the usable boards, the first of two with one name, and says what it skipped', () => {
    const result = parseExternalBoards({
      boards: [
        { name: 'only-name' },
        { name: 'broken', chips: 'die0' },
        { name: 'dup', soc: 'k1', chips: [{ die: 'die0' }, { die: '' }] },
        { name: 'dup', soc: 'k3' },
        { id: 'no-name' },
      ],
    })!
    expect(result.boards.map(board => [board.name, board.soc])).toEqual([['only-name', null], ['dup', 'k1']])
    expect(result.skipped).toHaveLength(4)
    expect(result.skipped.join('\n')).toMatch(/"broken".*chips/)
    expect(result.skipped.join('\n')).toMatch(/"dup".*chip 1/)
    expect(result.skipped.join('\n')).toMatch(/"dup".*repeated/)
    expect(result.skipped.join('\n')).toMatch(/without a name/)
    for (const board of result.boards) expectComplete({ ...board, remote: { ...board.remote!, moduleId: 'm' } })
  })
})

describe('parseExternalBoards: holders', () => {
  it('keeps a board whose holders are not BoardLab holders as it came, and says so', () => {
    const result = parseExternalBoards({
      boards: [{
        name: 'b',
        lease: { holder: 'boardlab:user:a' },
        waiters: [{ holder: 'boardlab:agent:a:codex/s1' }, { holder: 'user:c@lab-b~n_1' }, { holder: 'user:a_corp.com~5e9dce465b4c@lab-b' }, { holder: 'agent:a:codex/s1' }],
      }],
    })!
    expect(result.boards[0]!.lease!.holder).toBe('boardlab:user:a')
    expect(result.boards[0]!.waiters).toHaveLength(4)
    expect(result.skipped).toEqual([
      'board "b": holder "boardlab:user:a" is not a BoardLab holder, shown as it is',
      'board "b": holder "boardlab:agent:a:codex/s1" is not a BoardLab holder, shown as it is',
    ])
  })
})

describe('ExternalBoardBridge', () => {
  it('serves only complete boards that the page can draw', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const socket = await serveBoards(() => ({
      boards: [
        { name: 'only-name' },
        { name: 'bad', waiters: 'user:ann', lease: { holder: 'user:ann' } },
        { name: 'good', chips: [{ die: 'die0', online: true }], lease: { holder: 'user:troy' }, waiters: [{ holder: 'agent:troy/cli' }], remote: { peerLabel: 'lab', connected: true } },
      ],
    }))
    const bridge = new ExternalBoardBridge('lab-module', socket, () => {})
    await bridge.syncBoards()
    expect(bridge.boards.map(board => board.name)).toEqual(['only-name', 'good'])
    for (const board of bridge.boards) {
      expectComplete(board)
      expect(board.remote!.moduleId).toBe('lab-module')
    }
    expect(bridge.boards[0]!.remote!.peerLabel).toBe('lab-module')
    expect(() => renderCards(bridge.boards, 'user:troy')).not.toThrow()
    bridge.stop()
  })

  it('reports skipped entries once per change, not on every sync', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let boards: unknown[] = [{ name: 'good' }, { name: '' }]
    const socket = await serveBoards(() => ({ boards }))
    const bridge = new ExternalBoardBridge('lab-module', socket, () => {})
    await bridge.syncBoards()
    await bridge.syncBoards()
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0]![0])).toMatch(/lab-module.*\n.*name must be a non-empty string/)
    boards = [{ name: 'good' }, { name: 'x', chips: 1 }]
    await bridge.syncBoards()
    expect(error).toHaveBeenCalledTimes(2)
    boards = [{ name: 'good' }]
    await bridge.syncBoards()
    await bridge.syncBoards()
    expect(error).toHaveBeenCalledTimes(2)
    expect(bridge.boards.map(board => board.name)).toEqual(['good'])
    bridge.stop()
  })

  it.skipIf(!REMOTE_PEER_DIR)('passes a remote-peer board through unchanged', async () => {
    const { PeerClientManager } = await import(pathToFileURL(join(REMOTE_PEER_DIR!, 'src', 'peer-client.mjs')).href)
    const peer = { id: 'peer-1', alias: 'lab2', remark: 'Lab Two', address: '127.0.0.1:1', token: 't', insecureTls: false, enabled: true }
    const db = {
      nodeId: 'self-node',
      listLocalHolders: () => [],
      touchLocalHolder: () => {},
      getRemotePeer: () => peer,
      updateRemotePeerRuntime: () => {},
    }
    const manager = new PeerClientManager(db, () => 'self')
    const remoteBoard: Board = {
      name: 'k3-0', slot: 2, serial: 'sn-1', product: 'k3_evb', baseMac: 'aa:bb', soc: 'k3', notes: 'n', source: 'scan', mode: 'normal',
      chips: [
        { board: 'k3-0', die: 'die0', serialPath: '/dev/ttyUSB0', baud: 115200, alias: 'k3-0', downloadUsbPath: '3-1.1', usbId: '361c:1001', lastSeenAt: '2026-01-01T00:00:00.000Z', online: true, gateError: null },
        { board: 'k3-0', die: 'die1', serialPath: null, baud: 921600, alias: null, downloadUsbPath: null, usbId: null, lastSeenAt: null, online: false, gateError: 'x' },
      ],
      lease: { id: 'l1', board: 'k3-0', holder: 'user:alice', purpose: 'debug', startedAt: '2026-01-01T00:00:00.000Z', status: 'held', endedAt: null, endReason: null },
      waiters: [{ id: 'w1', board: 'k3-0', holder: 'agent:bob/claude', purpose: 'wait', queuedAt: '2026-01-01T00:01:00.000Z' }],
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      remote: null,
    }
    manager.rpcJson = async () => ({
      nodeId: 'remote-node', nodeName: 'remote',
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
      boards: [{ board: remoteBoard, canReset: true, canFastboot: false }],
    })
    const state = { peerId: peer.id, stopped: false, boards: [] as unknown[] }
    await manager.syncPeerBoards(state)
    expect(state.boards).toHaveLength(1)
    const sent = JSON.parse(JSON.stringify({ boards: state.boards }))
    const socket = await serveBoards(() => sent)
    const bridge = new ExternalBoardBridge('remote-peer', socket, () => {})
    await bridge.syncBoards()
    expect(bridge.boards).toEqual(sent.boards)
    bridge.stop()
  })
})

describe('external-boards module end to end', () => {
  it('lists only complete boards and locks the good one when a module also sends a bad one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const root = tempDir('external-boards-e2e-')
    const moduleDir = join(root, 'modules', 'bad-boards')
    mkdirSync(moduleDir, { recursive: true })
    const entry = join(root, 'bad-boards-module.mjs')
    writeFileSync(entry, MODULE_SOURCE)
    chmodSync(entry, 0o755)
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
      id: 'bad-boards', name: 'Bad Boards', category: 'lab', version: '0.1.0', entry: `node ${entry}`,
      contracts: ['lab.inventory@1'], capabilities: ['external-boards'],
    }))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const options = new Bench([]).options(db, { modulesDir: join(root, 'modules') })
    options.managedModulesDir = join(root, 'managed')
    options.stateDir = root
    options.socketPath = join(root, 'boardd.sock')
    const service = new BoardService(options)
    try {
      await waitFor(() => service.boards().some(board => board.name === 'good-s1'), 'the module to publish its boards')
      expect(service.boards().map(board => board.name)).toEqual(['only-name', 'good-s1'])
      const state = service.state('user:troy')
      expect(state.boards.map(board => board.name)).toEqual(['only-name', 'good-s1'])
      for (const board of state.boards) expectComplete(board)
      expect(() => renderCards(state.boards, 'user:troy')).not.toThrow()

      const lock = await service.lock('good-s1', 'user:troy', 'external boards test')
      expect(lock.token).toBe('module-token')
      await waitFor(() => service.boards().find(board => board.name === 'good-s1')?.lease?.holder === 'user:troy', 'the lease to show')
      expect(() => renderCards(service.boards(), 'user:troy')).not.toThrow()
      await service.unlockTarget('good-s1', { holder: 'user:troy', token: lock.token })
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  }, 20_000)
})

describe('console-backend online event', () => {
  it('applies the good aliases when one alias is malformed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const socket = join(tempDir('console-online-'), 'console.sock')
    const server = createServer((request, response) => {
      if (request.url !== '/console/events') { response.writeHead(404); response.end(); return }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(`event: online\ndata: ${JSON.stringify({ aliases: ['mux-a', 3, '', null, 'mux-b'] })}\n\n`)
      streams.push(response)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const events: string[] = []
    const bridge = new ConsoleBackendBridge('mux', socket, event => events.push(event.type))
    bridge.connect()
    try {
      await waitFor(() => bridge.online('mux-a'), 'the online aliases', 3000)
      expect(bridge.online('mux-b')).toBe(true)
      expect(bridge.online('3')).toBe(false)
      expect(events).toContain('changed')
    } finally {
      bridge.close()
    }
  }, 10_000)
})

const MODULE_SOURCE = `import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
const socket = process.env.BOARDS_MODULE_DATA_DIR + '/bad-boards.sock'
mkdirSync(process.env.BOARDS_MODULE_DATA_DIR, { recursive: true })
let lease = null
const events = new Set()
const boards = () => [
  { name: 'only-name' },
  { name: 'broken', chips: 'die0', waiters: {} },
  { name: 'good-s1', mode: 'normal', chips: [{ die: 'die0', online: true }], lease, waiters: [],
    remote: { peerLabel: 'Bad Lab', remoteSlot: 1, connected: true, permissions: { control: true, consoleRead: true } } },
]
const json = (response, value, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}
const read = request => new Promise(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => resolve(text ? JSON.parse(text) : {}))
})
const changed = () => { for (const stream of events) stream.write('event: changed\\ndata: {}\\n\\n') }
createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/boards') return json(response, { boards: boards() })
  if (request.method === 'GET' && request.url === '/events') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    events.add(response)
    response.on('close', () => events.delete(response))
    return
  }
  const body = await read(request)
  if (request.url === '/boards/lock' && body.board === 'good-s1') {
    lease = { id: 'l1', board: 'good-s1', holder: body.holder, purpose: body.purpose, startedAt: new Date().toISOString(), status: 'held' }
    changed()
    return json(response, { lease, token: 'module-token', gateToken: null, queued: null })
  }
  if (request.url === '/boards/unlock' && body.board === 'good-s1') {
    lease = null
    changed()
    return json(response, { ok: true })
  }
  json(response, { error: 'not found' }, 404)
}).listen(socket, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: socket } }) + '\\n')
})
`
