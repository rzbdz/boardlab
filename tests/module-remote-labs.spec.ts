import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExternalBoardBridge } from '../src/server/modules/external-bridge.ts'

const roots: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })

})

describe('external remote lab module target', () => {
  it('normalizes remote board snapshots and emits generic changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    const board = {
      name: 'bmc-k1-s1', slot: null, serial: null, product: 'k1', baseMac: null, soc: 'k1', notes: null,
      source: 'manual', mode: 'normal', lastSeenAt: null, chips: [{ die: 'die0', serialPath: 'host:s1', alias: null, online: true, usbId: null, downloadUsbPath: '2-1.4', gateError: null }],
      lease: null, waiters: [], lab: null, remote: { moduleId: 'wrong', peerLabel: 'BMC', remoteSlot: 1 },
    }
    const server = createServer((request, response) => {
      if (request.url === '/boards') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ boards: [board] }))
        return
      }
      response.writeHead(404)
      response.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const events: string[] = []
    const bridge = new ExternalBoardBridge('private-bmc', socket, event => events.push(event.type))
    bridge.start()
    await bridge.syncBoards()
    const mounted = bridge.boards[0]!
    expect(mounted.source).toBe('remote')
    expect(mounted.remote?.moduleId).toBe('private-bmc')
    expect(mounted.name).toBe('bmc-k1-s1')
    expect(mounted.chips[0]?.downloadUsbPath).toBe('2-1.4')
    expect(events).toContain('changed')
    bridge.stop()
    expect(bridge.boards).toEqual([])
  })
  it('keeps the prior snapshot across partial failures and cleans up on disconnect', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-failure-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    let fail = false
    const server = createServer((request, response) => {
      if (request.url !== '/boards') { response.writeHead(404); response.end(); return }
      if (fail) { response.writeHead(503); response.end('temporary failure'); return }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ boards: [{ name: 'board-1', chips: [], remote: { peerLabel: 'lab', remoteSlot: 1 } }] }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const bridge = new ExternalBoardBridge('remote', socket, () => {})
    bridge.start()
    await bridge.syncBoards()
    expect(bridge.boards).toHaveLength(1)
    fail = true
    await bridge.syncBoards()
    expect(bridge.boards).toHaveLength(1)
    bridge.stop()
    expect(bridge.boards).toEqual([])
  })


  it('deduplicates concurrent snapshots, retries event streams, and forwards holder auth', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-retry-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    let boardCalls = 0
    let eventCalls = 0
    let holderHeader = ''
    const server = createServer((request, response) => {
      if (request.url === '/boards') {
        boardCalls++
        holderHeader = String(request.headers['x-boards-holder'] ?? '')
        setTimeout(() => {
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ boards: [] }))
        }, 20)
        return
      }
      if (request.url === '/events') {
        eventCalls++
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end()
        return
      }
      response.writeHead(404)
      response.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const bridge = new ExternalBoardBridge('remote', socket, () => {})
    bridge.start()
    await Promise.all([bridge.syncBoards(), bridge.syncBoards(), bridge.syncBoards()])
    expect(boardCalls).toBe(1)
    await bridge.callJson('GET', '/boards', undefined, { holder: 'user:troy' })
    expect(holderHeader).toBe('user:troy')
    await new Promise(resolve => setTimeout(resolve, 1100))
    expect(eventCalls).toBeGreaterThanOrEqual(2)
    bridge.stop()
  })

  it('cancels an in-flight module request and clears lease state on disconnect', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-cancel-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    const server = createServer((request, response) => {
      if (request.url === '/boards') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ boards: [{ name: 'leased', chips: [], lease: { holder: 'user:troy' }, remote: { peerLabel: 'lab', remoteSlot: 1 } }] }))
        return
      }
      if (request.url === '/slow') {
        setTimeout(() => response.end('{}'), 500)
        return
      }
      response.writeHead(404)
      response.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const bridge = new ExternalBoardBridge('remote', socket, () => {})
    await bridge.syncBoards()
    expect(bridge.boards[0]?.lease?.holder).toBe('user:troy')
    const controller = new AbortController()
    const pending = bridge.callJson('GET', '/slow', undefined, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow()
    bridge.stop()
    expect(bridge.boards).toEqual([])
  })

  it('deduplicates concurrent snapshots, retries event streams, and forwards holder auth', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-retry-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    let boardCalls = 0
    let eventCalls = 0
    let holderHeader = ''
    const server = createServer((request, response) => {
      if (request.url === '/boards') {
        boardCalls++
        holderHeader = String(request.headers['x-boards-holder'] ?? '')
        setTimeout(() => {
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ boards: [] }))
        }, 20)
        return
      }
      if (request.url === '/events') {
        eventCalls++
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end()
        return
      }
      response.writeHead(404)
      response.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const bridge = new ExternalBoardBridge('remote', socket, () => {})
    bridge.start()
    await Promise.all([bridge.syncBoards(), bridge.syncBoards(), bridge.syncBoards()])
    expect(boardCalls).toBe(1)
    await bridge.callJson('GET', '/boards', undefined, { holder: 'user:troy' })
    expect(holderHeader).toBe('user:troy')
    await new Promise(resolve => setTimeout(resolve, 1100))
    expect(eventCalls).toBeGreaterThanOrEqual(2)
    bridge.stop()
  })

  it('cancels an in-flight module request and clears lease state on disconnect', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-lab-cancel-'))
    roots.push(root)
    const socket = join(root, 'module.sock')
    const server = createServer((request, response) => {
      if (request.url === '/boards') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ boards: [{ name: 'leased', chips: [], lease: { holder: 'user:troy' }, remote: { peerLabel: 'lab', remoteSlot: 1 } }] }))
        return
      }
      if (request.url === '/slow') {
        setTimeout(() => response.end('{}'), 500)
        return
      }
      response.writeHead(404)
      response.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const bridge = new ExternalBoardBridge('remote', socket, () => {})
    await bridge.syncBoards()
    expect(bridge.boards[0]?.lease?.holder).toBe('user:troy')
    const controller = new AbortController()
    const pending = bridge.callJson('GET', '/slow', undefined, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow()
    bridge.stop()
    expect(bridge.boards).toEqual([])
  })


})
