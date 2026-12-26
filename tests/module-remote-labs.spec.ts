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
})
