/**
 * End-to-end integration tests for unified `boards` fastboot/flash commands
 * and peer-to-peer board sharing via the `boardlab-hub/remote/peer` module.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BoardsClient } from '../src/shared/client.ts'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import type { ConsoleBackend, ConsoleSession } from '../src/server/console.ts'
import { compareSemver } from '../src/shared/semver.ts'
import { buildHistoryEntries } from '../src/ui/features/history/historyModel.ts'
import { holderOn } from '../src/ui/features/boards/boardState.ts'
import { HUB_DIR, hubModule } from './helpers/hub.ts'

const REMOTE_PEER_MODULE_DIR = hubModule('remote/peer')
const CUSTOM_SLOTS_MODULE_DIR = hubModule('control/custom-slots')
const HAS_REMOTE_PEER_HUB = REMOTE_PEER_MODULE_DIR !== null && CUSTOM_SLOTS_MODULE_DIR !== null
// remote-peer 0.2.0 is the first to carry agents and their owners across hosts.
const REMOTE_PEER_VERSION = REMOTE_PEER_MODULE_DIR
  ? String(JSON.parse(readFileSync(join(REMOTE_PEER_MODULE_DIR, 'manifest.json'), 'utf8')).version)
  : null
const HAS_AGENT_PEER = HAS_REMOTE_PEER_HUB && REMOTE_PEER_VERSION !== null && compareSemver(REMOTE_PEER_VERSION, '0.2.0') >= 0
if (HAS_REMOTE_PEER_HUB && !HAS_AGENT_PEER) {
  console.warn(`[remote-peer.spec] remote-peer ${REMOTE_PEER_VERSION} under ${HUB_DIR} predates 0.2.0: the cross-host people and agents test is skipped`)
}

let tempRoot: string
const cleanups: Array<() => Promise<void> | void> = []

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'boardlab-peer-e2e-'))
})

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!
    try { await fn() } catch {}
  }
  rmSync(tempRoot, { recursive: true, force: true })
})

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000, label = 'condition'): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await new Promise(r => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${(lastErr as Error).message}` : ''}`)
}

function createFakeMux() {
  const gates = new Map<string, { token: string, note: string } | null>()
  const outputs = new Map<string, Set<(data: Buffer) => void>>()
  const histories = new Map<string, string[]>()

  return {
    gates,
    emitOutput(alias: string, text: string) {
      const hist = histories.get(alias) ?? []
      hist.push(...text.split('\n').filter(Boolean))
      histories.set(alias, hist)
      for (const fn of outputs.get(alias) ?? []) fn(Buffer.from(text, 'utf8'))
    },
    console: {
      async open(alias: string, token?: string | null): Promise<ConsoleSession> {
        let listeners = outputs.get(alias)
        if (!listeners) { listeners = new Set(); outputs.set(alias, listeners) }
        const closeListeners = new Set<(reason: string) => void>()
        return {
          hello: { alias, device: `/dev/fake-${alias}`, baud: 115200, transport: 'fake' },
          history: [...(histories.get(alias) ?? ['[boot] ready'])],
          onOutput(fn: (data: Buffer) => void) {
            listeners!.add(fn)
            return () => listeners!.delete(fn)
          },
          onClose(fn: (reason: string) => void) {
            closeListeners.add(fn)
          },
          send(data: string | Uint8Array) {
            const gate = gates.get(alias)
            if (gate && gate.token !== token) throw new Error('gate rejected')
            const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
            const reply = `echo:${text.trim()} Linux-OK\n`
            for (const fn of listeners!) fn(Buffer.from(reply, 'utf8'))
          },
          close() {
            for (const fn of closeListeners) fn('closed')
          },
        }
      },
      async gate(alias: string, gate: { token: string, note: string } | null) {
        gates.set(alias, gate)
      },
      online: () => true,
      stopAll: async () => [],
      start: async (_adapter: any, alias: string) => alias,
      stop: async () => {},
    } satisfies ConsoleBackend,
  }
}

interface TestNode {
  name: string
  service: BoardService
  db: ReturnType<typeof openDatabase>
  socketPath: string
  httpPort: number
  peerPort: number
  fastbootCalls: string[][]
  scriptLogFile: string
  readScriptCalls: () => Array<{ slot: string, action: string, board: string }>
  gates: Map<string, { token: string, note: string } | null>
  client: (holder?: string) => BoardsClient
  proxy: <T = any>(method: string, path: string, body?: unknown) => Promise<T>
  httpReq: (method: string, path: string, body?: unknown) => Promise<{ status: number, text: string, json: any }>
}

async function startNode(name: string, options: {
  boards?: Array<{ name: string, slot: number, usbPath: string, usbId?: string, product?: string }>
  withRemotePeer?: boolean
} = {}): Promise<TestNode> {
  const dir = join(tempRoot, name)
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const socketPath = join(dir, 'boardd.sock')
  const fakeMux = createFakeMux()
  const fastbootCalls: string[][] = []
  const scriptLogFile = join(dir, 'script-calls.log')
  const usbDevices = (options.boards ?? []).map(b => ({
    path: b.usbPath,
    usbId: b.usbId ?? '361c:1001',
    serial: `sn-${b.name}`,
    product: b.product ?? 'K3-ROM',
  }))

  const service = new BoardService({
    db,
    stateDir: dir,
    socketPath,
    managedModulesDir: options.withRemotePeer === false ? null : join(dir, 'modules'),
    modulesDir: null,
    bootTiming: { firstMs: 10, laterMs: 10, waitMs: 500, pollMs: 20, fastbootSettleMs: 10 },
    ...(options.withRemotePeer === false
      ? {
          providers: [{
            id: 'control-custom-slots',
            title: 'Fake Custom Slots',
            contracts: ['lab.power@1'],
            call: async call => {
              const cfg = (call.config ?? {}) as Record<string, unknown>
              const slotObj = (cfg.slot ?? {}) as Record<string, unknown>
              const action = call.method === 'enter-download' ? 'fastboot' : 'reset'
              writeFileSync(scriptLogFile, `${slotObj.slot ?? ''}|${action}|${cfg.board ?? ''}\n`, { flag: 'a' })
              return { message: `ok:${action}` }
            },
          }],
        }
      : {}),
    console: () => fakeMux.console,
    hardware: {
      usb: () => usbDevices,
      serialAdapters: () => [],
      fastboot: {
        async run(args) {
          fastbootCalls.push(args)
          if (args.includes('getvar')) return `product: K3-EVB\nFinished.`
          return `OKAY [${args.join(' ')}]`
        },
      },
    },
  })

  if (options.withRemotePeer !== false) {
    if (!CUSTOM_SLOTS_MODULE_DIR) throw new Error(`Missing control/custom-slots module under ${HUB_DIR}`)
    await service.installModule('user:setup', { localPath: CUSTOM_SLOTS_MODULE_DIR, mode: 'link' })
  }

  // Seed local script slots & physical boards
  for (const b of options.boards ?? []) {
    const scriptBody = `#!/bin/sh\necho "$BOARDS_SLOT|$BOARDS_ACTION|$BOARDS_BOARD" >> "${scriptLogFile}"\necho "ok:$BOARDS_ACTION"\n`
    service.saveSlot('user:setup', {
      slot: b.slot,
      module: 'control-custom-slots',
      label: `slot-${b.slot}`,
      config: {
        resetScript: scriptBody,
        fastbootScript: scriptBody,
      },
    })
    service.addBoard('user:setup', {
      name: b.name,
      slot: b.slot,
      product: b.product ?? 'k3_evb',
      chips: [{ die: 'die0', serialPath: `/dev/ttyUSB${b.slot}`, alias: b.name, downloadUsbPath: b.usbPath, usbId: b.usbId ?? '361c:1001' }],
    })
  }

  const server = await serve(service, { port: 0, socketPath, uiDir: null })
  const addr = server.http[0]!.address()
  const httpPort = typeof addr === 'object' && addr ? addr.port : 0
  service.modulesManager.setSocketPath(socketPath)

  cleanups.push(async () => {
    service.modulesManager.stopAll()
    await server.close()
    db.close()
  })

  const httpReq = (method: string, path: string, body?: unknown) => new Promise<{ status: number, text: string, json: any }>((resolveReq, rejectReq) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = httpRequest({
      socketPath,
      method,
      path,
      headers: {
        'x-boards-holder': 'user:admin',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
      },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json: any = null
        try { json = JSON.parse(text) } catch {}
        resolveReq({ status: res.statusCode ?? 500, text, json })
      })
    })
    req.on('error', rejectReq)
    if (payload) req.write(payload)
    req.end()
  })

  const proxy = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await httpReq(method, `/api/modules/remote-peer/proxy${path}`, body)
    if (res.status >= 400) throw new Error(res.json?.error ?? res.text)
    return res.json as T
  }

  let peerPort = 0
  if (options.withRemotePeer !== false) {
    if (!REMOTE_PEER_MODULE_DIR) throw new Error(`Missing remote/peer module under ${HUB_DIR}`)
    // Pre-configure ephemeral port (0) and nodeName before linking module so parallel tests never clash on 35679.
    service.modulesManager.saveConfig('remote-peer', {
      nodeName: name,
      listenHost: '127.0.0.1',
      listenPort: 0,
    })
    await service.installModule('user:setup', { localPath: REMOTE_PEER_MODULE_DIR, mode: 'link' })
    await waitFor(() => service.modulesManager.getBridge('remote-peer'), 15_000, `${name} remote-peer IPC bridge`)
    const overview = await waitFor(async () => {
      const ov = await proxy('GET', '/ui/overview')
      return ov?.self?.listening ? ov : null
    }, 15_000, `${name} remote-peer peer server`)
    peerPort = overview.self.listenPort
  }

  const readScriptCalls = () => {
    try {
      return readFileSync(scriptLogFile, 'utf8').trim().split('\n').filter(Boolean).map(line => {
        const [slot = '', action = '', board = ''] = line.split('|')
        return { slot, action, board }
      })
    } catch {
      return []
    }
  }

  return {
    name,
    service,
    db,
    socketPath,
    httpPort,
    peerPort,
    fastbootCalls,
    scriptLogFile,
    readScriptCalls,
    gates: fakeMux.gates,
    client: (holder = 'user:admin') => new BoardsClient(socketPath, holder),
    proxy,
    httpReq,
  }
}

describe('unified local fastboot & flash commands', () => {
  it('supports fastbootStatus, flash, and allow-listed fastboot commands under lease', async () => {
    const node = await startNode('local-fb', {
      withRemotePeer: false,
      boards: [{ name: 'k3-0', slot: 0, usbPath: '3-1.1', product: 'k3_evb' }],
    })
    const cli = node.client('user:troy')

    const st = await cli.fastbootStatus('k3-0')
    expect(st).toMatchObject({ board: 'k3-0', die: 'die0', present: true, usbPath: '3-1.1', usbId: '361c:1001' })

    const imgPath = join(tempRoot, 'boot.img')
    writeFileSync(imgPath, Buffer.from('FAKE-BOOT-IMAGE-DATA'))

    // Must hold lock before flashing or running fastboot subcommands
    await expect(cli.flash('k3-0', 'boot', imgPath)).rejects.toThrow(/请先拿/)
    await expect(cli.fastbootCommand('k3-0', 'getvar', { arg: 'product' })).rejects.toThrow(/请先拿/)

    const lock = await cli.lock('k3-0', '刷写测试')
    // Reject unsafe partition names
    await expect(cli.flash('k3-0', '-badpart', imgPath, { token: lock.token })).rejects.toThrow(/分区名不合法/)

    const flashOut = await cli.flash('k3-0', 'boot', imgPath, { reboot: true, token: lock.token })
    expect(flashOut.output).toContain('OKAY')
    expect(node.fastbootCalls).toContainEqual(['-s', 'usb:3-1.1', 'flash', 'boot', imgPath])
    expect(node.fastbootCalls).toContainEqual(['-s', 'usb:3-1.1', 'reboot'])

    const gv = await cli.fastbootCommand('k3-0', 'getvar', { arg: 'product', token: lock.token })
    expect(gv.output).toContain('K3-EVB')
    const er = await cli.fastbootCommand('k3-0', 'erase', { arg: 'userdata', token: lock.token })
    expect(er.output).toContain('erase userdata')
  })
})

describe.skipIf(!HAS_REMOTE_PEER_HUB)(
  HAS_REMOTE_PEER_HUB
    ? 'remote-peer P2P module integration'
    : `remote-peer P2P module integration (skipped: remote/peer or control/custom-slots not found under ${HUB_DIR}; set BOARDS_TEST_HUB)`,
  () => {
  it('enforces per-token slot ACL, shared-slot FIFO queuing, remote console, fastboot/flash, symmetry, non-transitivity, and live disconnect/expiration states', async () => {
    const nodeA = await startNode('node-a', {
      boards: [
        { name: 'k3-s0', slot: 0, usbPath: '1-1.0' },
        { name: 'k3-s1', slot: 1, usbPath: '1-1.1' },
        { name: 'k3-s2', slot: 2, usbPath: '1-1.2' },
      ],
    })
    const nodeB = await startNode('node-b', {
      boards: [
        { name: 'b-s5', slot: 5, usbPath: '2-2.5' },
      ],
    })
    const nodeC = await startNode('node-c', { boards: [] })

    // 1. Verify module UI static serving & path traversal protection
    const uiRes = await nodeA.httpReq('GET', '/api/modules/remote-peer/ui/index.html')
    expect(uiRes.status).toBe(200)
    expect(uiRes.text).toContain('远程互联')
    const badUi = await nodeA.httpReq('GET', '/api/modules/remote-peer/ui/..%2fmanifest.json')
    expect(badUi.status).toBe(403)

    // 2. Self-connection must be refused
    const selfTk = await nodeA.proxy('POST', '/ui/tokens', {
      remark: '自连测试',
      slots: [0],
      expiresAt: null,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
    })
    await expect(nodeA.proxy('POST', '/ui/peers', {
      address: `127.0.0.1:${nodeA.peerPort}`,
      token: selfTk.token,
    })).rejects.toThrow(/不能连接本机自身节点/)
    await nodeA.proxy('DELETE', `/ui/tokens/${selfTk.record.id}`)

    // 3. Node A creates Token A (slots 0, 1; flash=true, steal=false) and Token B (slots 1, 2; flash=false, steal=false)
    const tkA = await nodeA.proxy('POST', '/ui/tokens', {
      remark: '用户A-驱动组',
      slots: [0, 1],
      expiresAt: null, // 永久不过期
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: true, steal: false },
    })
    const tkB = await nodeA.proxy('POST', '/ui/tokens', {
      remark: '用户B-测试组',
      slots: [1, 2],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
    })

    // Before connection: status should be 'never'
    let ovA = await nodeA.proxy('GET', '/ui/overview')
    expect(ovA.tokens.find((t: any) => t.id === tkA.record.id).status).toBe('never')

    // 4. Node B connects to Node A with host:port + Token A; Node C connects with host:port + Token B
    const peerBonA = await nodeB.proxy('POST', '/ui/peers', {
      address: `127.0.0.1:${nodeA.peerPort}`,
      token: tkA.token,
      alias: 'lab-a',
    })
    const peerConA = await nodeC.proxy('POST', '/ui/peers', {
      address: `127.0.0.1:${nodeA.peerPort}`,
      token: tkB.token,
      alias: 'lab-a',
    })
    expect(peerBonA.peer.alias).toBe('lab-a')
    expect(peerConA.peer.alias).toBe('lab-a')

    // Wait for remote boards to mount on Node B and Node C
    await waitFor(() => {
      const names = nodeB.service.boards().filter(b => b.remote).map(b => b.name).sort()
      return names.length === 2 ? names : null
    }, 8000, 'Node B remote boards')
    await waitFor(() => {
      const names = nodeC.service.boards().filter(b => b.remote).map(b => b.name).sort()
      return names.length === 2 ? names : null
    }, 8000, 'Node C remote boards')

    // Strict slot ACL verification: B sees ONLY 0, 1; C sees ONLY 1, 2
    expect(nodeB.service.boards().filter(b => b.remote).map(b => b.name).sort()).toEqual(['lab-a-k3-s0', 'lab-a-k3-s1'])
    expect(nodeC.service.boards().filter(b => b.remote).map(b => b.name).sort()).toEqual(['lab-a-k3-s1', 'lab-a-k3-s2'])

    // Live connection status on Node A MUST show 'connected' for both tokens
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      const a = ov.tokens.find((t: any) => t.id === tkA.record.id)
      const b = ov.tokens.find((t: any) => t.id === tkB.record.id)
      return a?.status === 'connected' && b?.status === 'connected' ? ov : null
    }, 8000, 'Node A live connected tokens')

    // 5. Symmetric P2P & Non-transitivity ("远端slot不可以二次分享")
    // Node B shares shareAll=true to Node A -> Node A should ONLY see Node B's local slot 5, NEVER Node A's own slot 0/1!
    const tkFromB = await nodeB.proxy('POST', '/ui/tokens', {
      remark: '回连给A',
      shareAll: true,
      expiresAt: null,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
    })
    // Also verify Node B explicitly rejects selecting a remote board for sharing
    await expect(nodeB.proxy('POST', '/ui/tokens', {
      remark: '非法转分享',
      boards: ['lab-a-k3-s1'],
      expiresAt: null,
    })).rejects.toThrow(/不允许二次分享/)

    await nodeA.proxy('POST', '/ui/peers', {
      address: `127.0.0.1:${nodeB.peerPort}`,
      token: tkFromB.token,
      alias: 'lab-b',
    })
    await waitFor(() => {
      const names = nodeA.service.boards().filter(b => b.remote).map(b => b.name)
      return names.length === 1 ? names : null
    }, 8000, 'Node A mounting Node B board')
    expect(nodeA.service.boards().filter(b => b.remote).map(b => b.name)).toEqual(['lab-b-b-s5'])

    // Node A controls Node B's slot 5 symmetrically!
    const cliA = nodeA.client('user:adminA')
    const lockB5 = await cliA.lock('lab-b-b-s5', '对等反向控制')
    await cliA.reset('lab-b-b-s5', lockB5.token)
    expect(nodeB.readScriptCalls().some(c => c.slot === '5' && c.action === 'reset')).toBe(true)
    await cliA.unlock('lab-b-b-s5', lockB5.token)

    // 6. Shared Slot 1: Locking + FIFO Queuing across Node B, Node C, and Node A local user!
    const cliB = nodeB.client('user:alice')
    const cliC = nodeC.client('user:bob')
    const cliALocal = nodeA.client('user:local-ops')

    const lockB = await cliB.lock('lab-a-k3-s1', '调试驱动')
    expect(lockB.lease?.holder).toBe('user:alice')
    // Host A's serial-mux gate must now be engaged for k3-s1
    await waitFor(() => nodeA.gates.get('k3-s1') != null, 3000, 'Host A serial gate engaged')

    // Node C tries immediate lock -> 423 locked; tries steal (steal=false) -> 403 forbidden before the module call
    await expect(cliC.lock('lab-a-k3-s1', '抢占')).rejects.toThrow(/正被/)
    await expect(cliC.steal('lab-a-k3-s1', '急用')).rejects.toThrow(/不支持抢锁/)

    // Node C joins queue (#1), Node A local user joins queue (#2)
    const qC = await cliC.lock('lab-a-k3-s1', '跑回归', 'join')
    expect(qC.queued?.position).toBe(1)
    const qA = await cliALocal.lock('k3-s1', '本地巡检', 'join')
    expect(qA.queued?.position).toBe(2)

    // 7. Remote console & send & fastboot/flash while Node B holds the lock
    const logRes = await cliB.log('lab-a-k3-s1')
    expect(logRes.lines).toContain('[boot] ready')
    const sendRes = await cliB.send('lab-a-k3-s1', { text: 'uname -a', wait: 'Linux-OK', timeoutMs: 3000, token: lockB.token })
    expect(sendRes.matched).toBe(true)
    expect(sendRes.output).toContain('echo:uname -a')

    const fbStatus = await cliB.fastbootStatus('lab-a-k3-s1')
    expect(fbStatus).toMatchObject({ board: 'lab-a-k3-s1', present: true, usbPath: '1-1.1' })

    await cliB.fastboot('lab-a-k3-s1', lockB.token)
    expect(nodeA.readScriptCalls().some(c => c.slot === '1' && c.action === 'fastboot')).toBe(true)

    const imgData = Buffer.from('REMOTE-KERNEL-IMAGE-PAYLOAD-1234567890')
    const imgSha = createHash('sha256').update(imgData).digest('hex')
    const imgFile = join(tempRoot, 'remote-boot.img')
    writeFileSync(imgFile, imgData)

    // Remote flash + reboot via unified `boards flash`
    const flashRes = await cliB.flash('lab-a-k3-s1', 'boot', imgFile, { reboot: true, token: lockB.token })
    expect(flashRes.output).toContain(imgSha)
    expect(nodeA.fastbootCalls.some(args => args[2] === 'flash' && args[3] === 'boot' && args[4]!.endsWith(imgSha))).toBe(true)

    // Remote multi-stage RAM boot via unified `boards boot` (reuses SHA-256 blob cache!)
    const bootRes = await cliB.boot('lab-a-k3-s1', [imgFile], undefined, lockB.token)
    expect(bootRes.output).toContain(imgSha)
    expect(nodeA.fastbootCalls.some(args => args[2] === 'stage' && args[3]!.endsWith(imgSha))).toBe(true)

    // Remote fastboot getvar command
    const gvRes = await cliB.fastbootCommand('lab-a-k3-s1', 'getvar', { arg: 'product', token: lockB.token })
    expect(gvRes.output).toContain('K3-EVB')

    // 8. Node B unlocks Slot 1 -> Node C (user:bob) is promoted from queue #1!
    await cliB.unlock('lab-a-k3-s1', lockB.token)

    await waitFor(() => {
      const b = nodeC.service.boards().find(item => item.name === 'lab-a-k3-s1')
      return b?.lease?.holder === 'user:bob' ? b : null
    }, 8000, 'Node C promoted to lock holder')

    // Node C can now reset Slot 1 (auto-claimed lease token), but flash is forbidden (flash=false)!
    await cliC.reset('lab-a-k3-s1')
    expect(nodeA.readScriptCalls().some(c => c.slot === '1' && c.action === 'reset')).toBe(true)
    await expect(cliC.flash('lab-a-k3-s1', 'boot', imgFile)).rejects.toThrow(/Fastboot 分区刷写/)

    // Node C unlocks -> Node A local user (user:local-ops) gets promoted!
    await cliC.unlock('lab-a-k3-s1')
    await waitFor(() => nodeA.service.board('k3-s1').lease?.holder === 'user:local-ops', 5000, 'Node A local user promoted')
    await cliALocal.unlock('k3-s1')

    // 9. Live disconnect detection: manual disconnect on Node B -> Node A immediately shows 'disconnected'
    await nodeB.proxy('POST', `/ui/peers/${peerBonA.peer.id}/toggle`, { enabled: false })
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      const a = ov.tokens.find((t: any) => t.id === tkA.record.id)
      return a?.status === 'disconnected' ? a : null
    }, 8000, 'Node A detects Node B manual disconnect')
    // Remote boards removed on Node B
    await waitFor(() => nodeB.service.boards().filter(b => b.remote).length === 0, 5000, 'Node B removes remote boards on disconnect')

    // Reconnect Node B -> Node A shows 'connected' again
    await nodeB.proxy('POST', `/ui/peers/${peerBonA.peer.id}/toggle`, { enabled: true })
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      return ov.tokens.find((t: any) => t.id === tkA.record.id)?.status === 'connected'
    }, 8000, 'Node A detects Node B reconnect')
    await waitFor(() => nodeB.service.boards().filter(b => b.remote).length === 2, 8000, 'Node B remote boards after reconnect')

    // Disabling remote-peer module on Node B -> Node A immediately shows 'disconnected'
    nodeB.service.toggleModule('user:admin', 'remote-peer', false)
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      return ov.tokens.find((t: any) => t.id === tkA.record.id)?.status === 'disconnected'
    }, 8000, 'Node A detects Node B module disable')

    // 10. Token expiration test: short-lived token expires -> rejects new connections and disconnects active ones
    const expTk = await nodeA.proxy('POST', '/ui/tokens', {
      remark: '短有效期用户',
      slots: [2],
      expiresAt: new Date(Date.now() + 200).toISOString(),
      permissions: { consoleRead: true, control: true, ramBoot: false, flash: false, steal: false },
    })
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      return ov.tokens.find((t: any) => t.id === expTk.record.id)?.status === 'expired'
    }, 5000, 'short-lived token expires')
    await expect(nodeC.proxy('POST', '/ui/peers', {
      address: `127.0.0.1:${nodeA.peerPort}`,
      token: expTk.token,
      alias: 'expired-test',
    })).rejects.toThrow(/已过期/)
    ovA = await nodeA.proxy('GET', '/ui/overview')
    expect(ovA.tokens.find((t: any) => t.id === expTk.record.id).status).toBe('expired')

    // 11. Hot reconfigure listenPort via module config (separated settings view!)
    const prevPort = nodeA.peerPort
    nodeA.service.saveModuleConfig('user:admin', 'remote-peer', { listenHost: '127.0.0.1', listenPort: 0, nodeName: 'node-a-renamed' })
    const reconfigured = await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      return ov.self.nodeName === 'node-a-renamed' && ov.self.listening ? ov : null
    }, 5000, 'Node A config hot reload')
    expect(reconfigured.self.listenPort).toBeGreaterThan(0)
    expect(prevPort).toBeGreaterThan(0)
  }, 45_000)

  it('releases leases on slot revoke/token disable/rotate and streams live remote console output', async () => {
    const nodeA = await startNode('node-revoke-a', {
      boards: [
        { name: 'k3-s0', slot: 0, usbPath: '1-2.0' },
        { name: 'k3-s1', slot: 1, usbPath: '1-2.1' },
      ],
    })
    const nodeB = await startNode('node-revoke-b', { boards: [] })
    const nodeC = await startNode('node-revoke-c', { boards: [] })

    const tkB = await nodeA.proxy('POST', '/ui/tokens', {
      remark: 'user-b',
      slots: [0, 1],
      expiresAt: null,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
    })
    const tkC = await nodeA.proxy('POST', '/ui/tokens', {
      remark: 'user-c',
      slots: [1],
      expiresAt: null,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: false },
    })

    await nodeB.proxy('POST', '/ui/peers', { address: `127.0.0.1:${nodeA.peerPort}`, token: tkB.token, alias: 'host-a' })
    await nodeC.proxy('POST', '/ui/peers', { address: `127.0.0.1:${nodeA.peerPort}`, token: tkC.token, alias: 'host-a' })

    await waitFor(() => nodeB.service.boards().filter(b => b.remote).length === 2, 8000, 'Node B 2 boards')
    await waitFor(() => nodeC.service.boards().filter(b => b.remote).length === 1, 8000, 'Node C 1 board')

    const cliB = nodeB.client('user:b1')
    const cliC = nodeC.client('user:c1')

    // Live SSE console stream over peer link
    const session = await nodeB.service.openConsole('host-a-k3-s1')
    const chunks: string[] = []
    session.onOutput(buf => chunks.push(buf.toString('utf8')))
    const lockB = await cliB.lock('host-a-k3-s1', '串口流测试')
    await cliB.send('host-a-k3-s1', { text: 'hello-stream', wait: 'Linux-OK', timeoutMs: 3000, token: lockB.token })
    await waitFor(() => chunks.join('').includes('echo:hello-stream'), 4000, 'live remote console chunk')
    session.close()

    // Node C queues on Slot 1
    await cliC.lock('host-a-k3-s1', '等槽位1', 'join')

    // Host A removes Slot 1 from tkB -> Node B's lock on Slot 1 MUST be released and promoted to Node C, and Slot 1 disappears from Node B!
    await nodeA.proxy('POST', `/ui/tokens/${tkB.record.id}`, { slots: [0] })
    await waitFor(() => nodeB.service.boards().filter(b => b.remote).map(b => b.name).join(',') === 'host-a-k3-s0', 8000, 'Node B drops revoked slot 1')
    await waitFor(() => nodeC.service.boards().find(b => b.name === 'host-a-k3-s1')?.lease?.holder === 'user:c1', 8000, 'Node C promoted after revoke')

    // Rotating tkC invalidates old connection and marks token disconnected
    const rotated = await nodeA.proxy('POST', `/ui/tokens/${tkC.record.id}/rotate`, {})
    expect(rotated.token).not.toBe(tkC.token)
    await waitFor(async () => {
      const ov = await nodeA.proxy('GET', '/ui/overview')
      return ov.tokens.find((t: any) => t.id === tkC.record.id)?.status === 'disconnected'
    }, 8000, 'tkC disconnected after rotate')

    // Disabling tkB disconnects Node B and releases any remaining lock on Slot 0
    await cliB.lock('host-a-k3-s0', '占用槽位0')
    await nodeA.proxy('POST', `/ui/tokens/${tkB.record.id}`, { enabled: false })
    await waitFor(() => nodeA.service.board('k3-s0').lease === null, 8000, 'Slot 0 lock released on token disable')
    const ovFinal = await nodeA.proxy('GET', '/ui/overview')
    expect(ovFinal.tokens.find((t: any) => t.id === tkB.record.id)?.status).toBe('disabled')
  }, 45_000)
})

describe.skipIf(!HAS_AGENT_PEER)(
  HAS_AGENT_PEER
    ? 'remote-peer people and agents across hosts'
    : `remote-peer people and agents across hosts (skipped: needs remote-peer 0.2.0 or later, found ${REMOTE_PEER_VERSION ?? 'none'} under ${HUB_DIR}; set BOARDS_TEST_HUB)`,
  () => {
  it('keeps b, b\'s agent, a and a\'s agent apart on one shared board on both hosts, and refuses an agent that steals', async () => {
    const host = await startNode('node-h', { boards: [{ name: 'k3-s1', slot: 1, usbPath: '1-1.1' }] })
    const consumer = await startNode('node-c', { boards: [] })
    const share = await host.proxy('POST', '/ui/tokens', {
      remark: 'lab-c',
      slots: [1],
      expiresAt: null,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: false, steal: true },
    })
    await consumer.proxy('POST', '/ui/peers', { address: `127.0.0.1:${host.peerPort}`, token: share.token, alias: 'lab-h' })
    const shared = 'lab-h-k3-s1'
    await waitFor(() => consumer.service.boards().some(b => b.name === shared), 8000, 'shared board on the consumer')

    // b and b's agent sit at the host; a and a's agent at the consumer.
    const b = host.client('user:b')
    const bAgent = host.client('agent:b:codex/s1')
    const a = consumer.client('user:a')
    const aAgent = consumer.client('agent:a:codex/s2')

    const first = await b.lock('k3-s1', 'b 调试')
    expect((await a.lock(shared, 'a 远端看日志', 'join')).queued).not.toBeNull()
    expect((await bAgent.lock('k3-s1', 'b 的 codex 跑测试', 'join')).queued).not.toBeNull()
    expect((await aAgent.lock(shared, 'a 的 codex 远端复位', 'join')).queued).not.toBeNull()

    // On the host, the consumer's two arrive in the host form with an origin from the token's remark and no local owner.
    const fromConsumer = (holder: string) => new RegExp(`^${holder.replace(/[/.]/g, '\\$&')}@lab-c~n_[0-9a-f]+~tk_[0-9a-f]+$`)
    const onHost = host.service.board('k3-s1')
    const hostHolders = [onHost.lease!.holder, ...onHost.waiters.map(w => w.holder)]
    expect(hostHolders[0]).toBe('user:b')
    expect(hostHolders[1]).toMatch(fromConsumer('user:a'))
    expect(hostHolders[2]).toBe('agent:b:codex/s1')
    expect(hostHolders[3]).toMatch(fromConsumer('agent:a:codex/s2'))
    expect(hostHolders.map(holder => holderOn(onHost, holder, 'user:b').label)).toEqual(['你', 'a（lab-c）', '你的 codex', 'a 的 codex（lab-c）'])
    const [remotePerson, remoteAgent] = [hostHolders[1]!, hostHolders[3]!]

    // On the consumer, its own holders come back unchanged and the host's carry the peer's alias.
    const onConsumer = await waitFor(() => {
      const board = consumer.service.boards().find(item => item.name === shared)
      return board?.waiters.length === 3 ? board : null
    }, 8000, 'queue on the consumer')
    const consumerHolders = [onConsumer.lease!.holder, ...onConsumer.waiters.map(w => w.holder)]
    expect(consumerHolders).toEqual(['user:b@lab-h', 'user:a', 'agent:b:codex/s1@lab-h', 'agent:a:codex/s2'])
    expect(consumerHolders.map(holder => holderOn(onConsumer, holder, 'user:a').label)).toEqual(['b（lab-h）', '你', 'b 的 codex（lab-h）', '你的 codex'])

    // An agent may not steal: not through its own boardd, not through the peer protocol, not in the host's boardd.
    await expect(aAgent.steal(shared, '急用')).rejects.toMatchObject({ status: 403 })
    const viaPeer = await fetch(`http://127.0.0.1:${host.peerPort}/peer/v1/boards/k3-s1/steal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${share.token}`, 'Content-Type': 'application/json', 'x-boardlab-caller': 'agent:a:codex/s2' },
      body: JSON.stringify({ reason: '急用' }),
    })
    expect(viaPeer.status).toBe(403)
    await expect(host.service.stealTarget('k3-s1', remoteAgent, '急用')).rejects.toThrow(/只有人可以抢锁/)
    expect(host.service.board('k3-s1').lease!.holder).toBe('user:b')

    // Each one uses the board when its turn comes and hands it on.
    await b.reset('k3-s1', first.token)
    await b.unlock('k3-s1', first.token)
    const turns: Array<[ReturnType<typeof host.client>, string, string]> = [
      [a, shared, remotePerson],
      [bAgent, 'k3-s1', 'agent:b:codex/s1'],
      [aAgent, shared, remoteAgent],
    ]
    for (const [client, board, hostHolder] of turns) {
      await waitFor(() => host.service.board('k3-s1').lease?.holder === hostHolder, 8000, `${hostHolder} promoted`)
      const turn = await client.lock(board, '轮到了')
      await client.reset(board, turn.token)
      await client.unlock(board, turn.token)
    }
    await waitFor(() => host.service.board('k3-s1').lease === null, 8000, 'board free')
    expect(host.readScriptCalls().filter(call => call.action === 'reset')).toHaveLength(4)

    // Host history: four leases and four actors, shown as the four people and agents they are.
    const hostHistory = host.service.history()
    expect(hostHistory.leases.filter(lease => lease.board === 'k3-s1').map(lease => lease.holder).sort()).toEqual([...hostHolders].sort())
    const hostEntries = buildHistoryEntries(hostHistory, 'user:b').filter(entry => entry.board === 'k3-s1' && entry.actor !== 'user:setup')
    const hostActors = new Map(hostEntries.map(entry => [entry.actorKey, entry.actorLabel]))
    expect([...hostActors.values()].sort()).toEqual(['a 的 codex（lab-c）', 'a（lab-c）', '你', '你的 codex'].sort())

    // Consumer history records what its own two did on the shared board, as themselves.
    const consumerEntries = buildHistoryEntries(consumer.service.history(), 'user:a').filter(entry => entry.board === shared)
    const consumerActors = new Map(consumerEntries.map(entry => [entry.actorKey, entry.actorLabel]))
    expect([...consumerActors.values()].sort()).toEqual(['你', '你的 codex'].sort())
    expect(consumer.service.history().actions.filter(action => action.board === shared).every(action => ['user:a', 'agent:a:codex/s2'].includes(action.actor))).toBe(true)
    // remote-peer keeps and renews the lease tokens itself and does not declare lease-tokens: boardd keeps none.
    expect(consumer.db.prepare('SELECT COUNT(*) AS n FROM module_lease_tokens').get()).toEqual({ n: 0 })
  }, 45_000)
})
