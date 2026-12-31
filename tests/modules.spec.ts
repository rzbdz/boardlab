import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ProcessProvider } from '../src/server/modules/process-provider.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { KernelError } from '../src/kernel/errors.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'
import { ConsoleBackendBridge } from '../src/server/modules/console-bridge.ts'
import { parseOnlineEvent, parseSessionEvent } from '../src/server/modules/console-protocol.ts'
import { HUB_DIR, hubModule } from './helpers/hub.ts'
import { freePort } from './helpers/ports.ts'

const CUSTOM_SLOTS_HUB_DIR = hubModule('control/custom-slots')
const CONSOLE_SERIAL_MUX_HUB_DIR = hubModule('console/serial-mux')
const HAS_CUSTOM_SLOTS_HUB = CUSTOM_SLOTS_HUB_DIR !== null
const HAS_CONSOLE_SERIAL_MUX_HUB = CONSOLE_SERIAL_MUX_HUB_DIR !== null

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'modules-test-'))
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('console-backend IPC protocol', () => {
  it('normalizes online and session events while rejecting malformed payloads', () => {
    expect(parseOnlineEvent({ aliases: ['a', 'a', 'b'] })).toEqual({ aliases: ['a', 'b'], skipped: 0 })
    expect(parseOnlineEvent({ aliases: ['a', 3, ''] })).toEqual({ aliases: ['a'], skipped: 2 })
    expect(parseOnlineEvent({ aliases: 'a' })).toBeNull()

    expect(parseSessionEvent('hello', { alias: 'a', device: '/dev/ttyUSB0', baud: 921600, transport: 'mux' }, 'fallback', 'backend'))
      .toEqual({ type: 'hello', value: { alias: 'a', device: '/dev/ttyUSB0', baud: 921600, transport: 'mux' } })
    expect(parseSessionEvent('hello', { baud: 0 }, 'fallback', 'backend'))
      .toEqual({ type: 'hello', value: { alias: 'fallback', device: null, baud: 115200, transport: 'backend' } })
    expect(parseSessionEvent('history', ['one', 2, 'two'], 'a', 'backend'))
      .toEqual({ type: 'history', value: ['one', 'two'] })
    expect(parseSessionEvent('output', { dataBase64: Buffer.from('ok').toString('base64') }, 'a', 'backend'))
      .toEqual({ type: 'output', value: Buffer.from('ok') })
    expect(parseSessionEvent('output', { dataBase64: 3 }, 'a', 'backend')).toBeNull()
    // Only canonical standard base64: no truncated or foreign characters, no URL-safe alphabet, no stray padding bits
    // ('b2t=' decodes to "ok" like 'b2s=').
    for (const dataBase64 of ['b2s', 'b2s=!', '!!!!', '-_8=', 'b2t=', 'b2s=b2s=']) {
      expect(parseSessionEvent('output', { dataBase64 }, 'a', 'backend'), dataBase64).toBeNull()
    }
    expect(parseSessionEvent('closed', { reason: 'lost' }, 'a', 'backend'))
      .toEqual({ type: 'closed', value: 'closed' })
    expect(parseSessionEvent('unknown', {}, 'a', 'backend')).toBeNull()
  })

  it('applies only valid online events from a backend to its ports', async () => {
    const socket = join(tempDir, 'console.sock')
    const streams: ServerResponse[] = []
    const server = createServer((request, response) => {
      if (request.url !== '/console/events') { response.writeHead(404); response.end(); return }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(`event: online\ndata: ${JSON.stringify({ aliases: ['mux-a', '', 7] })}\n\n`)
      streams.push(response)
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const changes: string[] = []
    const bridge = new ConsoleBackendBridge('mux', socket, event => changes.push(event.type))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const waitFor = async (check: () => boolean, label: string) => {
      const deadline = Date.now() + 5000
      while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    bridge.connect()
    try {
      await waitFor(() => bridge.online('mux-a'), 'the first online event')
      expect(bridge.online('')).toBe(false)
      expect(bridge.online('7')).toBe(false)
      expect(changes).toEqual(['changed'])
      // An event that is not a list changes nothing; the next valid one replaces the ports.
      streams[0]!.write(`event: online\ndata: ${JSON.stringify({ aliases: 'mux-b' })}\n\n`)
      streams[0]!.write(`event: online\ndata: ${JSON.stringify({ aliases: ['mux-c'] })}\n\n`)
      await waitFor(() => bridge.online('mux-c'), 'the second valid online event')
      expect(bridge.online('mux-a')).toBe(false)
      expect(bridge.online('m')).toBe(false)
      expect(changes).toEqual(['changed', 'changed'])
    } finally {
      bridge.close()
      error.mockRestore()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('ProcessProvider', () => {
  const manifestFor = (id: string, entry: string, contracts: string[] = ['lab.power@1']): ModuleManifest => ({
    id,
    name: id,
    category: 'power',
    version: '0.1.0',
    entry,
    contracts,
  })

  const callFor = (provider: ProcessProvider): Promise<unknown> => provider.call({
    target: 'board1',
    contract: 'lab.power@1',
    method: 'reset',
    input: {},
    caller: { holder: 'user:troy' },
    config: {},
    lease: null,
    signal: new AbortController().signal,
  })

  const expectWriteFailure = async (promise: Promise<unknown>, id: string): Promise<void> => {
    const error = await promise.then(() => null, reason => reason)
    expect(error).toBeInstanceOf(KernelError)
    expect(error).toMatchObject({ code: 'failed' })
    expect(error?.message).toMatch(new RegExp(`^向模块 ${id} 发送请求失败：`))
  }

  const closedStdinProvider = (id: string): { provider: ProcessProvider, announced: Promise<void> } => {
    const modDir = join(tempDir, `${id}-module`)
    mkdirSync(modDir, { recursive: true })
    writeFileSync(join(modDir, 'index.mjs'), `
import { closeSync } from 'node:fs';
closeSync(0);
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/stdinClosed', params: {} }) + '\\n');
setInterval(() => {}, 1000);
`)

    let announcedResolve!: () => void
    const announced = new Promise<void>(resolve => { announcedResolve = resolve })
    const provider = new ProcessProvider(
      manifestFor(id, `${process.execPath} index.mjs`),
      modDir,
      {},
      { onNotification: method => { if (method === '$/stdinClosed') announcedResolve() } },
    )
    return { provider, announced }
  }

  it('spawns child process, handles JSON-RPC 2.0 calls, and handles SIGTERM cleanly', async () => {
    const modDir = join(tempDir, 'dummy-module')
    mkdirSync(modDir, { recursive: true })

    // A simple mock node script responding to JSON-RPC
    const script = `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line.trim());
  if (msg.method === 'lab.power@1/reset') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: 'reset ok' } }) + '\\n');
  } else if (msg.method === 'action/ping') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { message: 'unknown method' } }) + '\\n');
  }
});
`
    writeFileSync(join(modDir, 'index.mjs'), script)

    const manifest: ModuleManifest = {
      id: 'dummy-power',
      name: 'Dummy Power',
      category: 'power',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }

    const provider = new ProcessProvider(manifest, modDir)
    let childPid = 0
    try {
      provider.start()
      expect(provider.running).toBe(true)
      expect(typeof provider.pid).toBe('number')
      childPid = provider.pid!

      const res = await provider.call({
        target: 'board1',
        contract: 'lab.power@1',
        method: 'reset',
        input: {},
        caller: { holder: 'user:troy' },
        config: {},
        lease: null,
        signal: new AbortController().signal,
      })

      expect(res).toEqual({ message: 'reset ok' })

      const actionRes = await provider.customAction('ping')
      expect(actionRes).toEqual({ pong: true })
    } finally {
      provider.stop()
    }

    expect(provider.running).toBe(false)
    await expect.poll(() => { try { process.kill(childPid, 0); return true } catch { return false } }).toBe(false)
  })

  it('isolates child crash and surfaces error to caller without killing parent', async () => {
    const modDir = join(tempDir, 'crash-module')
    mkdirSync(modDir, { recursive: true })

    const script = `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', () => {
  process.exit(1);
});
`
    writeFileSync(join(modDir, 'index.mjs'), script)

    const manifest: ModuleManifest = {
      id: 'crash-mod',
      name: 'Crash Module',
      category: 'power',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }

    const provider = new ProcessProvider(manifest, modDir)
    try {
      provider.start()
      await expect(provider.call({
        target: 'board1',
        contract: 'lab.power@1',
        method: 'reset',
        input: {},
        caller: { holder: 'user:troy' },
        config: {},
        lease: null,
        signal: new AbortController().signal,
      })).rejects.toThrow(/模块进程已退出/)
    } finally {
      provider.stop()
    }
  })

  it('swallows closed-stdin errors while dropping best-effort notifications', async () => {
    const { provider, announced } = closedStdinProvider('closed-stdin')
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => { uncaught.push(error) }
    process.on('uncaughtException', onUncaught)
    try {
      provider.start()
      await announced
      provider.notify('$/configChanged', { value: 1 })
      provider.notify('$/configChanged', { value: 2 })
      provider.notify('$/configChanged', { value: 3 })
      await expectWriteFailure(provider.customAction('after-close'), 'closed-stdin')
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
      provider.stop()
    }
  }, 15000)

  it('fails every request write promptly after a module closes stdin', async () => {
    const { provider, announced } = closedStdinProvider('failed-writes')
    try {
      provider.start()
      await announced
      await expectWriteFailure(callFor(provider), 'failed-writes')
      await expectWriteFailure(provider.customAction('ping'), 'failed-writes')
      await expectWriteFailure(provider.callMcpTool('ping', {
        arguments: {},
        caller: { holder: 'user:troy' },
        config: {},
        lease: null,
      }), 'failed-writes')
    } finally {
      provider.stop()
    }
  }, 15000)

  it('keeps an earlier request pending when a later write fails', async () => {
    const modDir = join(tempDir, 'pending-request-module')
    mkdirSync(modDir, { recursive: true })
    const triggerFile = join(modDir, 'answer.trigger')
    writeFileSync(join(modDir, 'index.mjs'), `
import { closeSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const trigger = process.env.TRIGGER_FILE;
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  process.stdin.destroy();
  closeSync(0);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/stdinClosed', params: {} }) + '\\n');
  const timer = setInterval(() => {
    if (!existsSync(trigger)) return;
    clearInterval(timer);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { answer: 'A' } }) + '\\n');
  }, 5);
});
`)

    let announcedResolve!: () => void
    const announced = new Promise<void>(resolve => { announcedResolve = resolve })
    const provider = new ProcessProvider(
      manifestFor('pending-request', `${process.execPath} index.mjs`),
      modDir,
      { TRIGGER_FILE: triggerFile },
      { onNotification: method => { if (method === '$/stdinClosed') announcedResolve() } },
    )
    try {
      provider.start()
      const requestA = callFor(provider)
      await announced
      await expectWriteFailure(provider.customAction('after-close'), 'pending-request')
      writeFileSync(triggerFile, 'answer')
      await expect(requestA).resolves.toEqual({ answer: 'A' })
    } finally {
      provider.stop()
    }
  }, 15000)

  it('restarts a gone child on the next call', async () => {
    const modDir = join(tempDir, 'restart-module')
    mkdirSync(modDir, { recursive: true })
    const markerFile = join(modDir, 'started.marker')
    writeFileSync(join(modDir, 'index.mjs'), `
import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const marker = process.env.MARKER_FILE;
const first = !existsSync(marker);
if (first) writeFileSync(marker, 'started');
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (first) process.exit(1);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { restarted: true } }) + '\\n');
});
`)

    const provider = new ProcessProvider(
      manifestFor('restart-module', `${process.execPath} index.mjs`),
      modDir,
      { MARKER_FILE: markerFile },
    )
    try {
      provider.start()
      const firstPid = provider.pid
      await expect(callFor(provider)).rejects.toThrow(/模块进程已退出/)
      const result = await callFor(provider)
      expect(result).toEqual({ restarted: true })
      expect(provider.pid).not.toBe(firstPid)
    } finally {
      provider.stop()
    }
  }, 15000)
})

describe('ModuleManager', () => {
  it('discovers modules in category subdirectories, manages toggle and persists config in sqlite', async () => {
    const modulesRoot = join(tempDir, 'modules')
    const haDir = join(modulesRoot, 'power', 'home-assistant')
    mkdirSync(haDir, { recursive: true })

    const script = `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line.trim());
  if (msg.method === 'action/test') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, message: 'connected' } }) + '\\n');
  }
});
`
    writeFileSync(join(haDir, 'index.mjs'), script)

    const manifest: ModuleManifest = {
      id: 'control-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'control',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
      ui: {
        title: 'HA Settings',
        fields: [{ key: 'url', label: 'URL', type: 'string' }],
        actions: [{ id: 'test', label: '测试' }],
      },
    }
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify(manifest))

    const db = openDatabase(join(tempDir, 'test.sqlite'))
    const registry = new Registry()
    const manager = new ModuleManager(modulesRoot, db, registry)

    try {
      const list = manager.list()
      expect(list.length).toBe(1)
      expect(list[0]?.manifest.id).toBe('control-home-assistant')
      expect(list[0]?.enabled).toBe(true)
      expect(list[0]?.running).toBe(true)

      // Test action
      const actionRes = await manager.runAction('control-home-assistant', 'test')
      expect(actionRes).toEqual({ ok: true, message: 'connected' })

      // Save and retrieve config
      manager.saveConfig('control-home-assistant', { url: 'http://ha.local:8123' })
      expect(manager.getConfig('control-home-assistant')).toEqual({ url: 'http://ha.local:8123' })

      // Toggle off
      expect(manager.toggle('control-home-assistant', false)).toBe(false)
      expect(manager.list()[0]?.enabled).toBe(false)
      expect(manager.list()[0]?.running).toBe(false)

      // Toggle on
      expect(manager.toggle('control-home-assistant', true)).toBe(true)
      expect(manager.list()[0]?.enabled).toBe(true)
      expect(manager.list()[0]?.running).toBe(true)
    } finally {
      manager.stopAll()
      db.close()
    }
  })

  it('routes target power invocation through out-of-process provider when explicitly bound', async () => {
    const modulesRoot = join(tempDir, 'modules-route')
    const haDir = join(modulesRoot, 'control', 'home-assistant')
    mkdirSync(haDir, { recursive: true })

    const script = `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line.trim());
  if (msg.method === 'lab.power@1/reset') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: 'ha module reset ok' } }) + '\\n');
  }
});
`
    writeFileSync(join(haDir, 'index.mjs'), script)

    const manifest: ModuleManifest = {
      id: 'control-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'control',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify(manifest))

    const db = openDatabase(join(tempDir, 'test-route.sqlite'))
    const registry = new Registry()
    const manager = new ModuleManager(modulesRoot, db, registry)

    try {
      registry.addTarget({ id: 'board-mod', kind: 'board', names: ['board-mod'], scope: 'local' })
      registry.bind('board-mod', 'lab.power@1', 'control-home-assistant')

      const provider = registry.resolve('board-mod', 'lab.power@1')?.provider
      expect(provider?.id).toBe('control-home-assistant')

      const res = await provider?.call({
        target: 'board-mod',
        contract: 'lab.power@1',
        method: 'reset',
        input: {},
        caller: { holder: 'user:troy' },
        config: {},
        lease: null,
        signal: new AbortController().signal,
      })
      expect(res).toEqual({ message: 'ha module reset ok' })
    } finally {
      manager.stopAll()
      db.close()
    }
  })

  it('disabling a control module hides its slots, boards, and targets while leaving other control modules working', async () => {
    const modulesRoot = join(tempDir, 'modules-ha-disable')
    const haDir = join(modulesRoot, 'control', 'home-assistant')
    mkdirSync(haDir, { recursive: true })
    writeFileSync(join(haDir, 'index.mjs'), `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: 'ha module ok' } }) + '\\n');
  }
});
`)
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify({
      id: 'control-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'control',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }))

    const { BoardService } = await import('../src/server/service.ts')
    const db = openDatabase(join(tempDir, 'ha-disable.sqlite'))
    const svc = new BoardService({
      db,
      modulesDir: modulesRoot,
      providers: [{
        id: 'fake-custom',
        title: 'Fake Custom',
        contracts: ['lab.power@1'],
        call: async () => ({ message: 'script ok' }),
      }],
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
      },
    })

    try {
      svc.saveSlot('user:troy', {
        slot: 0,
        module: 'control-home-assistant',
        config: { resetEntity: 'switch.board_0_reset', fastbootEntity: 'button.board_0_fastboot_mode' },
      })
      svc.saveSlot('user:troy', {
        slot: 1,
        module: 'control-home-assistant',
        config: { resetEntity: 'switch.board_1_reset', fastbootEntity: 'button.board_1_fastboot_mode' },
      })
      svc.saveSlot('user:troy', {
        slot: 4,
        module: 'fake-custom',
        label: '米家插座-gemini',
        config: { resetScript: '#!/bin/sh\necho ok' },
      })
      svc.addBoard('user:troy', { name: 'ha-board', slot: 1 })
      svc.addBoard('user:troy', { name: 'script-board', slot: 4 })

      await svc.lock('ha-board', 'user:troy', 'test')
      await svc.lock('script-board', 'user:troy', 'test')

      // Enabled: both control-home-assistant slots (0, 1) and fake-custom slot 4 are visible
      expect(svc.slots().map(s => s.slot)).toEqual([0, 1, 4])
      expect(svc.boards().map(b => b.name)).toEqual(['ha-board', 'script-board'])
      await svc.reset('ha-board', { holder: 'user:troy' })

      // Disable control-home-assistant: its slots (0, 1) and board disappear, only slot 4 & script-board remain
      const disabled = svc.toggleModule('user:troy', 'control-home-assistant', false)
      expect(disabled.enabled).toBe(false)
      expect(disabled.running).toBe(false)
      expect(svc.slots().map(s => s.slot)).toEqual([4])
      expect(svc.boards().map(b => b.name)).toEqual(['script-board'])
      const stDisabled = svc.state('user:troy')
      expect(stDisabled.slots.filter(s => !stDisabled.boards.some(b => b.slot === s.slot))).toEqual([])
      expect((await svc.targets()).map(t => t.id)).not.toContain('ha-board')
      expect((await svc.targets()).map(t => t.id)).not.toContain('slot:0')
      await expect(svc.target('ha-board')).rejects.toThrow(/没有/)
      await expect(svc.reset('ha-board', { holder: 'user:troy' })).rejects.toThrow(/槽位 1 的控制模块 control-home-assistant 没有安装或没有启用/)
      await svc.reset('script-board', { holder: 'user:troy' })

      // Re-enable control-home-assistant: its slots and board reappear and work again
      const enabled = svc.toggleModule('user:troy', 'control-home-assistant', true)
      expect(enabled.enabled).toBe(true)
      expect(svc.slots().map(s => s.slot)).toEqual([0, 1, 4])
      expect(svc.boards().map(b => b.name)).toEqual(['ha-board', 'script-board'])
      await svc.reset('ha-board', { holder: 'user:troy' })

      const actions = svc.history(10).actions
      expect(actions.some(a => a.kind === 'module-disable' && a.detail === 'control-home-assistant')).toBe(true)
      expect(actions.some(a => a.kind === 'module-enable' && a.detail === 'control-home-assistant')).toBe(true)
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it.skipIf(!HAS_CUSTOM_SLOTS_HUB)(
    HAS_CUSTOM_SLOTS_HUB
      ? 'runs custom-slots out-of-process module and hides custom slots when disabled'
      : `runs custom-slots out-of-process module and hides custom slots when disabled (skipped: ${join(HUB_DIR, 'control', 'custom-slots')} not found; set BOARDS_TEST_HUB)`,
    async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const db = openDatabase(join(tempDir, 'custom-slots.sqlite'))
    const svc = new BoardService({
      db,
      modulesDir: HUB_DIR,
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
      },
    })

    try {
      const mods = svc.modules()
      expect(mods.map(m => m.manifest.id)).toContain('control-custom-slots')
      expect(mods.find(m => m.manifest.id === 'control-custom-slots')?.running).toBe(true)

      svc.saveSlot('user:troy', {
        slot: 4,
        module: 'control-custom-slots',
        label: '米家插座-gemini',
        config: {
          resetScript: '#!/bin/sh\necho "reset:$BOARDS_SLOT:$BOARDS_ACTION:$BOARDS_BOARD"',
          fastbootScript: '#!/bin/sh\necho "fb:$BOARDS_SLOT:$BOARDS_ACTION:$BOARDS_BOARD"',
        },
      })
      svc.addBoard('user:troy', { name: 'gemini', slot: 4 })
      await svc.lock('gemini', 'user:troy', 'test custom module')

      // Reset and fastboot execute through out-of-process control-custom-slots module
      await svc.reset('gemini', { holder: 'user:troy' })
      await svc.fastboot('gemini', { holder: 'user:troy' })
      const recent = svc.history(10).actions
      expect(recent.find(a => a.kind === 'reset' && a.board === 'gemini')?.message).toBe('reset:4:reset:gemini')
      expect(recent.find(a => a.kind === 'fastboot' && a.board === 'gemini')?.message).toBe('fb:4:fastboot:gemini')

      // Non-zero exit code from script surfaces as hardware error
      svc.saveSlot('user:troy', {
        slot: 5,
        module: 'control-custom-slots',
        label: 'failing-slot',
        config: { resetScript: '#!/bin/sh\necho boom\nexit 2' },
      })
      svc.addBoard('user:troy', { name: 'bad-board', slot: 5 })
      await svc.lock('bad-board', 'user:troy', 'test fail')
      await expect(svc.reset('bad-board', { holder: 'user:troy' })).rejects.toThrow(/脚本退出码 2：boom/)

      // Disable control-custom-slots: custom slots and boards disappear, saving slots under it is rejected
      const off = svc.toggleModule('user:troy', 'control-custom-slots', false)
      expect(off.enabled).toBe(false)
      expect(svc.slots()).toEqual([])
      expect(svc.boards()).toEqual([])
      expect(() => svc.saveSlot('user:troy', { slot: 6, module: 'control-custom-slots', config: { resetScript: '#!/bin/sh\necho x' } })).toThrow(/控制模块 control-custom-slots 没有安装或没有启用/)

      // Re-enable control-custom-slots: slots & boards return
      const on = svc.toggleModule('user:troy', 'control-custom-slots', true)
      expect(on.enabled).toBe(true)
      expect(svc.slots().map(s => s.slot)).toEqual([4, 5])
      expect(svc.boards().map(b => b.name)).toEqual(['gemini', 'bad-board'])
      await svc.reset('gemini', { holder: 'user:troy' })
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it('exposes module list, config (with redacted passwords), action, and toggle endpoints over HTTP/Unix socket via BoardsClient', async () => {
    const modulesRoot = join(tempDir, 'modules-http')
    const haDir = join(modulesRoot, 'control', 'home-assistant')
    mkdirSync(haDir, { recursive: true })
    writeFileSync(join(haDir, 'index.mjs'), `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'action/test') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, url: msg.params?.config?.url, hasTok: msg.params?.config?.token === 'secret-tok' } }) + '\\n');
  } else if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: 'ok' } }) + '\\n');
  }
});
`)
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify({
      id: 'control-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'control',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
      ui: {
        title: 'HA 设置',
        fields: [
          { key: 'url', label: 'URL', type: 'string' },
          { key: 'token', label: 'Token', type: 'password' },
        ],
        actions: [{ id: 'test', label: '测试连接' }],
      },
    }))

    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient } = await import('../src/shared/client.ts')
    const db = openDatabase(join(tempDir, 'http-mod.sqlite'))
    const sock = join(tempDir, 'boardd.sock')
    const svc = new BoardService({
      db,
      modulesDir: modulesRoot,
      providers: [{
        id: 'fake-custom',
        title: 'Fake Custom',
        contracts: ['lab.power@1'],
        call: async () => ({ message: null }),
      }],
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
      },
    })
    const server = await serve(svc, { port: 0, socketPath: sock, uiDir: null })
    const client = new BoardsClient(sock, 'user:troy')

    try {
      svc.saveSlot('user:troy', { slot: 0, module: 'control-home-assistant', config: { resetEntity: 'switch.board_0_reset' } })
      svc.saveSlot('user:troy', { slot: 4, module: 'fake-custom', label: '米家', config: { resetScript: '#!/bin/sh\necho ok' } })
      svc.addBoard('user:troy', { name: 'gemini', slot: 4 })

      const list = await client.modules()
      expect(list.modules).toHaveLength(1)
      expect(list.modules[0]?.manifest.id).toBe('control-home-assistant')

      const single = await client.module('control-home-assistant')
      expect(single.enabled).toBe(true)

      const savedCfg = await client.saveModuleConfig('control-home-assistant', { url: 'http://ha.local:8123', token: 'secret-tok' })
      expect(savedCfg).toEqual({ id: 'control-home-assistant', config: { url: 'http://ha.local:8123' }, secretsSet: ['token'] })
      const cfg = await client.moduleConfig('control-home-assistant')
      expect(cfg).toEqual({ id: 'control-home-assistant', config: { url: 'http://ha.local:8123' }, secretsSet: ['token'] })

      const actionRes = await client.runModuleAction('control-home-assistant', 'test')
      expect(actionRes).toEqual({ ok: true, url: 'http://ha.local:8123', hasTok: true })

      // Before disable: slot 0 (empty) + slot 4 (gemini)
      const before = await client.state()
      expect(before.slots.map(s => s.slot)).toEqual([0, 4])

      // Disable HA via HTTP API: slot 0 disappears, only slot 4 remains
      const disabled = await client.toggleModule('control-home-assistant', false)
      expect(disabled.enabled).toBe(false)
      const afterDisable = await client.state()
      expect(afterDisable.slots.map(s => s.slot)).toEqual([4])
      expect(afterDisable.boards.map(b => b.name)).toEqual(['gemini'])

      // Re-enable HA via HTTP API: slot 0 reappears
      const enabled = await client.toggleModule('control-home-assistant', true)
      expect(enabled.enabled).toBe(true)
      const afterEnable = await client.state()
      expect(afterEnable.slots.map(s => s.slot)).toEqual([0, 4])
    } finally {
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  async function startMarketHarness(prefix: string) {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient } = await import('../src/shared/client.ts')

    const db = openDatabase(join(tempDir, `${prefix}.sqlite`))
    const managedDir = join(tempDir, `managed-${prefix}`)
    const sock = join(tempDir, `${prefix}.sock`)
    const svc = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: managedDir,
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })
    const server = await serve(svc, { port: 0, socketPath: sock, uiDir: null })
    const client = new BoardsClient(sock, 'user:troy')

    return {
      client,
      async close() {
        await server.close()
        svc.modulesManager.stopAll()
        db.close()
      },
    }
  }

  it('enforces built-in official source defaults, normalizes custom source URLs, and supports local link/reload/uninstall/tgz import', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const harness = await startMarketHarness('market-offline')
    const { client } = harness

    try {
      // 1. Built-in official source points to the GitHub hub, verifies TLS, and cannot be deleted or edited
      const initialSources = (await client.moduleSources()).sources
      const official = initialSources.find(s => s.id === 'official' && s.builtin)
      expect(official).toBeDefined()
      expect(official?.url).toBe('https://raw.githubusercontent.com/troy-mitchell/boardlab-hub/main/dist/registry.json')
      expect(official?.insecureTls).toBe(false)
      await expect(client.removeModuleSource('official')).rejects.toThrow(/内置官方源不可删除/)
      await expect(client.saveModuleSource({ id: 'official', name: 'Modified Official', url: 'https://gitlab.dc.com:8443/troy/boardlab-hub.git' })).rejects.toThrow(/内置官方源不可编辑/)

      // 2. Add a custom source using the .git URL (auto-normalized to /-/raw/main/dist/registry.json)
      const mirror = await client.saveModuleSource({
        id: 'gitlab-mirror',
        name: 'GitLab Custom Mirror',
        url: 'https://gitlab.dc.com:8443/troy/boardlab-hub.git',
        insecureTls: true,
      })
      expect(mirror.url).toBe('https://gitlab.dc.com:8443/troy/boardlab-hub/-/raw/main/dist/registry.json')

      // 3. Local developer Link + Reload + Uninstall (without deleting developer source dir)
      const devDir = join(tempDir, 'dev-mod')
      mkdirSync(devDir, { recursive: true })
      writeFileSync(join(devDir, 'manifest.json'), JSON.stringify({
        id: 'dev-power',
        name: 'Dev Power',
        category: 'power',
        version: '0.1.0',
        entry: 'node index.mjs',
        contracts: ['lab.power@1'],
        ui: { title: 'Dev Power', actions: [{ id: 'ping', label: 'Ping' }] },
      }))
      writeFileSync(join(devDir, 'index.mjs'), `
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l.trim());
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { rev: 1 } }) + '\\n');
});
`)
      const preview = await client.inspectLocalModule(devDir)
      expect(preview.manifest.id).toBe('dev-power')
      expect(preview.alreadyInstalled).toBe(false)

      const linked = await client.installModule({ localPath: devDir, mode: 'link' })
      expect(linked.installKind).toBe('local-link')
      expect(await client.runModuleAction('dev-power', 'ping')).toEqual({ rev: 1 })

      // Edit local module in place and reload
      writeFileSync(join(devDir, 'manifest.json'), JSON.stringify({
        id: 'dev-power',
        name: 'Dev Power',
        category: 'power',
        version: '0.2.0',
        entry: 'node index.mjs',
        contracts: ['lab.power@1'],
        ui: { title: 'Dev Power', actions: [{ id: 'ping', label: 'Ping' }] },
      }))
      writeFileSync(join(devDir, 'index.mjs'), `
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l.trim());
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { rev: 2 } }) + '\\n');
});
`)
      const reloaded = await client.reloadModule('dev-power')
      expect(reloaded.manifest.version).toBe('0.2.0')
      expect(await client.runModuleAction('dev-power', 'ping')).toEqual({ rev: 2 })

      // Uninstall dev-power: module removed from boardd, original devDir preserved intact
      await client.uninstallModule('dev-power')
      expect((await client.modules()).modules.some(m => m.manifest.id === 'dev-power')).toBe(false)
      expect(existsSync(join(devDir, 'manifest.json'))).toBe(true)

      // 4. Local .tgz import (copy mode)
      const localTgz = join(tempDir, 'dev-power.tgz')
      execFileSync('tar', ['-czf', localTgz, '-C', devDir, '.'])
      const imported = await client.installModule({ localPath: localTgz, mode: 'copy' })
      expect(imported.installKind).toBe('local-copy')
      expect(imported.manifest.id).toBe('dev-power')

      // 5. Remove custom source succeeds
      await client.removeModuleSource('gitlab-mirror')
      expect((await client.moduleSources()).sources.some(s => s.id === 'gitlab-mirror')).toBe(false)
    } finally {
      await harness.close()
    }
  }, 30_000)

  it.skipIf(process.env.BOARDS_TEST_NETWORK !== '1')(
    process.env.BOARDS_TEST_NETWORK === '1'
      ? 'syncs and installs real modules from the GitHub hub and aggregates multi-source packages'
      : 'syncs and installs real modules from the GitHub hub and aggregates multi-source packages (skipped: set BOARDS_TEST_NETWORK=1)',
    async () => {
      const harness = await startMarketHarness('market-network')
      const { client } = harness

      try {
        // 1. Sync built-in official source directly from GitHub (modulesDir is null, so no local fallback)
        const officialSync = await client.syncModuleSources('official') as { source: { lastError: string | null }, moduleCount: number }
        expect(officialSync.source.lastError).toBeNull()
        expect(officialSync.moduleCount).toBeGreaterThanOrEqual(4)

        // 2. Add a custom mirror source and sync it from GitHub
        await client.saveModuleSource({
          id: 'github-mirror',
          name: 'GitHub Custom Mirror',
          url: 'https://raw.githubusercontent.com/troy-mitchell/boardlab-hub/main/dist/registry.json',
        })
        const mirrorSync = await client.syncModuleSources('github-mirror') as { source: { lastError: string | null }, moduleCount: number }
        expect(mirrorSync.source.lastError).toBeNull()
        expect(mirrorSync.moduleCount).toBeGreaterThanOrEqual(4)

        // 3. Market aggregates all four real hub modules across official + github-mirror
        const market = (await client.moduleMarket()).modules
        const haEntry = market.find(m => m.id === 'control-home-assistant')!
        const customSlotsEntry = market.find(m => m.id === 'control-custom-slots')!
        const scanEntry = market.find(m => m.id === 'tools-scan')!
        const fwEntry = market.find(m => m.id === 'firmware-default')!
        expect(haEntry).toBeDefined()
        expect(customSlotsEntry).toBeDefined()
        expect(scanEntry).toBeDefined()
        expect(fwEntry).toBeDefined()
        expect(haEntry.latestVersion).toBe('0.1.1')
        expect(customSlotsEntry.latestVersion).toBe('0.1.1')
        expect(scanEntry.latestVersion).toBe('0.1.0')
        expect(fwEntry.latestVersion).toBe('0.1.0')
        expect(market.filter(m => m.id === 'control-home-assistant').map(m => m.sourceId)).toEqual(['official', 'github-mirror'])
        expect(market.filter(m => m.id === 'control-custom-slots').map(m => m.sourceId)).toEqual(['official', 'github-mirror'])

        // 4. Install control-custom-slots from the real official source (downloads .tgz + verifies sha256)
        const installedSlots = await client.installModule({ id: 'control-custom-slots', sourceId: 'official' })
        expect(installedSlots.sourceId).toBe('official')
        expect(installedSlots.installKind).toBe('registry')
        expect(installedSlots.installedVersion).toBe('0.1.1')
        expect(installedSlots.running).toBe(true)

        // 5. Install control-home-assistant from the custom mirror source, then switch source to official
        const installedHaMirror = await client.installModule({ id: 'control-home-assistant', sourceId: 'github-mirror' })
        expect(installedHaMirror.sourceId).toBe('github-mirror')
        expect(installedHaMirror.installedVersion).toBe('0.1.1')
        expect(installedHaMirror.running).toBe(true)

        const installedHaOfficial = await client.installModule({ id: 'control-home-assistant', sourceId: 'official' })
        expect(installedHaOfficial.sourceId).toBe('official')
        expect(installedHaOfficial.installedVersion).toBe('0.1.1')
        expect(installedHaOfficial.running).toBe(true)
      } finally {
        await harness.close()
      }
    },
    30_000,
  )

  describe('official source migration', () => {
    const GITHUB_REGISTRY_URL = 'https://raw.githubusercontent.com/troy-mitchell/boardlab-hub/main/dist/registry.json'
    const cachedIndex = (id: string) => JSON.stringify({ schemaVersion: 1, name: id, modules: [{
      id: `${id}-mod`,
      name: `${id} module`,
      category: 'control',
      description: '',
      author: 'test',
      contracts: ['lab.power@1'],
      versions: [{ version: '0.1.0', minBoardlabVersion: '0.1.0', downloadUrl: `https://${id}.invalid/pkg.tgz`, sha256: 'ab' }],
    }] })

    const seed = (prefix: string, officialUrl: string) => {
      const db = openDatabase(join(tempDir, `${prefix}.sqlite`))
      const managedDir = join(tempDir, `managed-${prefix}`)
      const cacheDir = join(managedDir, 'cache', 'sources')
      mkdirSync(cacheDir, { recursive: true })
      db.prepare(`
        INSERT INTO module_sources(id, name, url, auth_token, builtin, enabled, insecure_tls, last_sync_at, last_error, created_at)
        VALUES(?, ?, ?, NULL, 1, 0, 1, ?, ?, ?)
      `).run('official', 'BoardLab 官方源 (boardlab-hub)', officialUrl, '2026-12-01T00:00:00.000Z', 'previous sync error', '2026-11-01T00:00:00.000Z')
      db.prepare(`
        INSERT INTO module_sources(id, name, url, auth_token, builtin, enabled, insecure_tls, last_sync_at, last_error, created_at)
        VALUES(?, ?, ?, NULL, 0, 1, 1, ?, ?, ?)
      `).run('custom-team', 'Team Registry', 'https://example.invalid/custom/registry.json', '2026-12-02T00:00:00.000Z', 'keep this error', '2026-11-02T00:00:00.000Z')
      writeFileSync(join(cacheDir, 'official.json'), cachedIndex('official'))
      writeFileSync(join(cacheDir, 'custom-team.json'), cachedIndex('custom-team'))
      return { db, managedDir, cacheDir }
    }

    const customUntouched = (sources: Array<{ id: string, url: string, insecureTls: boolean, enabled: boolean, lastSyncAt: string | null, lastError: string | null }>, cacheDir: string) => {
      expect(sources.find(s => s.id === 'custom-team')).toMatchObject({
        url: 'https://example.invalid/custom/registry.json',
        insecureTls: true,
        enabled: true,
        lastSyncAt: '2026-12-02T00:00:00.000Z',
        lastError: 'keep this error',
      })
      expect(readFileSync(join(cacheDir, 'custom-team.json'), 'utf8')).toBe(cachedIndex('custom-team'))
    }

    it.each([
      'https://gitlab.dc.com/troy/boardlab-hub/-/raw/main/dist/registry.json',
      'https://gitlab.dc.com:8443/ai-tools/boardlab-hub/-/raw/main/dist/registry.json',
      'https://gitlab.dc.com:8443/troy/boardlab-hub/-/raw/main/dist/registry.json',
    ])('moves the official source from %s to GitHub with TLS verification and drops its cached index', async previousUrl => {
      const { existsSync } = await import('node:fs')
      const { ModuleMarketplace, OFFICIAL_SOURCE_URL } = await import('../src/server/modules/marketplace.ts')
      const { db, managedDir, cacheDir } = seed('market-migrate', previousUrl)
      try {
        const market = new ModuleMarketplace(db, managedDir)
        const sources = market.listSources()
        expect(OFFICIAL_SOURCE_URL).toBe(GITHUB_REGISTRY_URL)
        expect(sources.find(s => s.id === 'official')).toMatchObject({
          url: GITHUB_REGISTRY_URL,
          builtin: true,
          enabled: false,
          insecureTls: false,
          lastSyncAt: null,
          lastError: null,
        })
        expect(existsSync(join(cacheDir, 'official.json'))).toBe(false)
        customUntouched(sources, cacheDir)
        expect(market.listCachedMarket([]).map(m => m.id)).toEqual(['custom-team-mod'])

        // A later start leaves the migrated row and a freshly synced index alone.
        db.prepare("UPDATE module_sources SET last_sync_at=? WHERE id='official'").run('2026-12-03T00:00:00.000Z')
        writeFileSync(join(cacheDir, 'official.json'), cachedIndex('official'))
        const again = new ModuleMarketplace(db, managedDir).listSources()
        expect(again.find(s => s.id === 'official')).toMatchObject({
          url: GITHUB_REGISTRY_URL,
          enabled: false,
          insecureTls: false,
          lastSyncAt: '2026-12-03T00:00:00.000Z',
          lastError: null,
        })
        expect(readFileSync(join(cacheDir, 'official.json'), 'utf8')).toBe(cachedIndex('official'))
        customUntouched(again, cacheDir)
      } finally {
        db.close()
      }
    })

    it('leaves an official source on a custom address alone', async () => {
      const { ModuleMarketplace } = await import('../src/server/modules/marketplace.ts')
      const customUrl = 'https://hub.example.invalid/boardlab-hub/dist/registry.json'
      const { db, managedDir, cacheDir } = seed('market-custom-official', customUrl)
      try {
        const sources = new ModuleMarketplace(db, managedDir).listSources()
        expect(sources.find(s => s.id === 'official')).toMatchObject({
          url: customUrl,
          builtin: true,
          enabled: false,
          insecureTls: true,
          lastSyncAt: '2026-12-01T00:00:00.000Z',
          lastError: 'previous sync error',
        })
        expect(readFileSync(join(cacheDir, 'official.json'), 'utf8')).toBe(cachedIndex('official'))
        customUntouched(sources, cacheDir)
      } finally {
        db.close()
      }
    })
  })

  it('migrates legacy power-* IDs to control-*, supports module file upload/restore, tools-scan gating, and firmware-default single-file boot auto-prepend', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient } = await import('../src/shared/client.ts')

    const modulesRoot = join(tempDir, 'modules-v2')
    const managedDir = join(tempDir, 'managed-v2')
    const haDir = join(modulesRoot, 'control', 'home-assistant')
    const scanDir = join(modulesRoot, 'tools', 'scan')
    const fwDir = join(modulesRoot, 'firmware', 'default')
    mkdirSync(join(scanDir, 'assets'), { recursive: true })
    mkdirSync(join(fwDir, 'assets'), { recursive: true })
    mkdirSync(haDir, { recursive: true })

    const stubEntry = `
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l.trim());
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }) + '\n');
});
`
    writeFileSync(join(haDir, 'index.mjs'), stubEntry)
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify({
      id: 'control-home-assistant', name: 'HA Control', category: 'control', version: '0.1.1',
      entry: 'node index.mjs', contracts: ['lab.power@1'],
    }))

    writeFileSync(join(scanDir, 'index.mjs'), stubEntry)
    writeFileSync(join(scanDir, 'assets', 'minor-board-info.bin'), Buffer.from('DEFAULT-MINOR-FW'))
    writeFileSync(join(scanDir, 'manifest.json'), JSON.stringify({
      id: 'tools-scan', name: '一键扫描', category: 'tools', version: '0.1.0',
      entry: 'node index.mjs', contracts: ['lab.scan@1'],
      ui: {
        title: '扫描配置', editMode: true,
        navTabs: [{ key: 'scan', label: '扫描', icon: 'radar', order: 20, when: 'hasSlots' }],
        files: [{ key: 'minor-board-info', label: 'minor-board-info', defaultPath: 'assets/minor-board-info.bin', maxSizeMb: 4 }],
        fields: [{ key: 'usbId', label: 'USB ID', type: 'string', default: '361c:1001' }],
      },
    }))

    writeFileSync(join(fwDir, 'index.mjs'), stubEntry)
    writeFileSync(join(fwDir, 'assets', 'FSBL.bin'), Buffer.from('DEFAULT-FSBL'))
    writeFileSync(join(fwDir, 'assets', 'u-boot-opensbi.itb'), Buffer.from('DEFAULT-UBOOT'))
    writeFileSync(join(fwDir, 'manifest.json'), JSON.stringify({
      id: 'firmware-default', name: '默认引导固件', category: 'firmware', version: '0.1.0',
      entry: 'node index.mjs', contracts: ['lab.firmware@1'],
      ui: {
        title: '默认固件',
        files: [
          { key: 'fsbl', label: 'FSBL', defaultPath: 'assets/FSBL.bin', maxSizeMb: 4 },
          { key: 'u-boot-opensbi', label: 'U-Boot', defaultPath: 'assets/u-boot-opensbi.itb', maxSizeMb: 4 },
        ],
      },
    }))

    const db = openDatabase(join(tempDir, 'v2.sqlite'))
    db.prepare(`INSERT INTO modules(id, enabled, config, install_kind) VALUES('control-home-assistant', 1, '{"url":"http://ha.local:8123"}', 'local-link')`).run()

    const stagedFiles: string[] = []
    const svc = new BoardService({
      db,
      modulesDir: modulesRoot,
      managedModulesDir: managedDir,
      hardware: {
        usb: () => [{ path: '1-1', usbId: '361c:1001', serial: null, product: null }],
        serialAdapters: () => [],
        fastboot: {
          run: async (args) => {
            if (args.includes('stage')) stagedFiles.push(args[args.indexOf('stage') + 1]!)
            return 'OKAY'
          },
        },
      },
      sleep: async () => {},
    })
    const sock = join(tempDir, 'v2.sock')
    const server = await serve(svc, { port: 0, socketPath: sock, uiDir: null })
    const client = new BoardsClient(sock, 'user:troy')

    try {
      // 1. control-home-assistant loads with preserved config
      const mods = (await client.modules()).modules
      expect(mods.some(m => m.manifest.id === 'control-home-assistant')).toBe(true)
      const haConf = await client.moduleConfig('control-home-assistant')
      expect(haConf.config.url).toBe('http://ha.local:8123')

      // 2. Module file upload & restore-default on tools-scan, and firmware catalog listing from enabled modules
      const fwBefore = (await client.state()).firmware
      expect(fwBefore.map(f => `${f.soc}/${f.purpose}`).sort()).toEqual(['k3/fsbl', 'k3/minor-board-info', 'k3/u-boot-opensbi'])
      expect(fwBefore.find(f => f.purpose === 'minor-board-info')?.note).toContain('一键扫描')
      expect(fwBefore.find(f => f.purpose === 'fsbl')?.note).toContain('默认引导固件')
      const scanModBefore = await client.module('tools-scan')
      expect(scanModBefore.files?.[0]?.isCustom).toBe(false)
      const uploaded = await client.uploadModuleFile('tools-scan', 'minor-board-info', 'custom-minor.bin', Buffer.from('CUSTOM-MINOR-FW').toString('base64'))
      expect(uploaded.isCustom).toBe(true)
      expect(uploaded.filename).toBe('custom-minor.bin')
      expect(uploaded.size).toBe(15)
      expect((await client.state()).firmware.find(f => f.purpose === 'minor-board-info')?.note).toContain('自定义上传')
      const restored = await client.restoreModuleFile('tools-scan', 'minor-board-info')
      expect(restored.isCustom).toBe(false)
      expect(restored.size).toBe(16)

      // 3. Disabling tools-scan blocks startScan and hides minor-board-info from firmware catalog
      await client.toggleModule('tools-scan', false)
      expect((await client.state()).firmware.some(f => f.purpose === 'minor-board-info')).toBe(false)
      await expect(svc.startScan('user:troy', { confirmed: true })).rejects.toThrow(/扫描模块已禁用/)
      await client.toggleModule('tools-scan', true)
      expect((await client.state()).firmware.some(f => f.purpose === 'minor-board-info')).toBe(true)

      // 4. firmware-default auto-prepends default fsbl + u-boot-opensbi on single-file boot,
      //    bare names resolve from enabled modules, and disabled/unknown names fail with not-found
      svc.saveSlot('user:troy', { slot: 1, module: 'control-home-assistant', config: { resetEntity: 'switch.r1', fastbootEntity: 'button.f1' } })
      svc.addBoard('user:troy', { name: 'k3-test', slot: 1, chips: [{ die: 'die0', downloadUsbPath: '1-1', usbId: '361c:1001' }] })
      const lock = await svc.lock('k3-test', 'user:troy', 'boot test')
      const kernelPath = join(tempDir, 'Image.itb')
      writeFileSync(kernelPath, Buffer.from('KERNEL-IMAGE'))
      await svc.boot('k3-test', { holder: 'user:troy', token: lock.token }, { files: [kernelPath] })
      expect(stagedFiles).toHaveLength(3)
      expect(stagedFiles[0]).toMatch(/FSBL\.bin$/)
      expect(stagedFiles[1]).toMatch(/u-boot-opensbi\.itb$/)
      expect(stagedFiles[2]).toBe(kernelPath)

      // Bare names resolve to module files
      stagedFiles.length = 0
      await svc.boot('k3-test', { holder: 'user:troy', token: lock.token }, { files: ['fsbl', 'u-boot-opensbi', kernelPath] })
      expect(stagedFiles).toHaveLength(3)
      expect(stagedFiles[0]).toMatch(/FSBL\.bin$/)
      expect(stagedFiles[1]).toMatch(/u-boot-opensbi\.itb$/)
      expect(stagedFiles[2]).toBe(kernelPath)

      // Unknown firmware name gives not-found error with module hint
      await expect(svc.stage('k3-test', { holder: 'user:troy', token: lock.token }, { firmware: 'unknown-fw' }))
        .rejects.toMatchObject({ code: 'not-found', message: expect.stringMatching(/固件或扫描模块|没有已启用模块提供/) })

      // Disabling firmware-default hides its firmware and rejects bare-name resolution
      await client.toggleModule('firmware-default', false)
      expect((await client.state()).firmware.map(f => f.purpose)).toEqual(['minor-board-info'])
      await expect(svc.boot('k3-test', { holder: 'user:troy', token: lock.token }, { files: ['fsbl', 'u-boot-opensbi', kernelPath] }))
        .rejects.toMatchObject({ code: 'not-found', message: expect.stringMatching(/固件或扫描模块|没有已启用模块提供/) })
      await client.toggleModule('firmware-default', true)
    } finally {
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it('persists module auto-sync settings, validates integer minutes, and runs scheduled sync', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const db = openDatabase(join(tempDir, 'auto-sync.sqlite'))
    const managedDir = join(tempDir, 'auto-sync-modules')
    const hubReg = join(tempDir, 'auto-sync-registry.json')
    writeFileSync(hubReg, JSON.stringify({
      version: 1,
      name: 'Test Hub',
      generatedAt: new Date().toISOString(),
      modules: [],
    }))

    const svc = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: managedDir,
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })

    // Disable default remote official source and add a local file:// registry source
    db.prepare("UPDATE module_sources SET enabled=0 WHERE id='official'").run()
    svc.saveModuleSource('user:troy', { id: 'local-test', name: 'Local Test', url: `file://${hubReg}`, enabled: true })

    const sock = join(tempDir, 'auto-sync.sock')
    const { createServer: createNetServer } = await import('node:net')
    const port = await new Promise<number>((resolvePort, reject) => {
      const s = createNetServer()
      s.once('error', reject)
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port
        s.close(() => resolvePort(p))
      })
    })
    const server = await serve(svc, { port, socketPath: sock, uiDir: null })

    try {
      // Defaults: enabled=true, intervalMinutes=10
      expect(svc.state('user:troy').moduleSync).toEqual({
        enabled: true,
        intervalMinutes: 10,
        lastAutoSyncAt: null,
        lastAutoSyncOk: null,
        lastAutoSyncMessage: null,
      })

      const getRes = await fetch(`http://127.0.0.1:${port}/api/settings/module-sync`)
      expect(getRes.status).toBe(200)
      expect(await getRes.json()).toMatchObject({ enabled: true, intervalMinutes: 10 })

      // Rejects invalid minutes (float, 0, negative)
      for (const bad of [0, -3, 2.5, '10']) {
        const res = await fetch(`http://127.0.0.1:${port}/api/settings/module-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, intervalMinutes: bad }),
        })
        expect(res.status).toBe(400)
      }

      // Updates interval to 15 minutes
      const updateRes = await fetch(`http://127.0.0.1:${port}/api/settings/module-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, intervalMinutes: 15 }),
      })
      expect(updateRes.status).toBe(200)
      expect(await updateRes.json()).toMatchObject({ enabled: true, intervalMinutes: 15 })

      // Auto-sync executes when enabled and records last status
      svc.startModuleAutoSync()
      await svc.runAutoModuleSync()
      const afterSync = svc.moduleSyncSettings()
      expect(afterSync.lastAutoSyncAt).toBeTruthy()
      expect(afterSync.lastAutoSyncOk).toBe(true)
      expect(afterSync.lastAutoSyncMessage).toContain('1/1')

      // Disabling auto-sync keeps stored intervalMinutes and skips execution
      const offRes = await fetch(`http://127.0.0.1:${port}/api/settings/module-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      })
      expect(offRes.status).toBe(200)
      expect(await offRes.json()).toMatchObject({ enabled: false, intervalMinutes: 15 })

      const prevAt = svc.moduleSyncSettings().lastAutoSyncAt
      await svc.runAutoModuleSync()
      expect(svc.moduleSyncSettings().lastAutoSyncAt).toBe(prevAt)
    } finally {
      svc.stopModuleAutoSync()
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it.skipIf(!HAS_CONSOLE_SERIAL_MUX_HUB)(
    HAS_CONSOLE_SERIAL_MUX_HUB
      ? 'enforces single-active mutual exclusion for console category, bridges console-serial-mux backend, and supports /api/console?raw=1'
      : `enforces single-active mutual exclusion for console category, bridges console-serial-mux backend, and supports /api/console?raw=1 (skipped: ${join(HUB_DIR, 'console', 'serial-mux')} not found; set BOARDS_TEST_HUB)`,
    async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { createServer: createNetServer } = await import('node:net')
    const { encodeMessage, FrameDecoder } = await import('./fakes/mux-framing.ts')

    const root = mkdtempSync(join(tmpdir(), 'boardlab-console-mod-'))
    const db = openDatabase(join(root, 'console.sqlite'))
    const managedDir = join(root, 'modules')
    const muxHome = join(root, '.serial-mux')
    mkdirSync(join(muxHome, 'run'), { recursive: true })
    mkdirSync(join(muxHome, 'sock'), { recursive: true })

    // Create a fake serial-mux Unix socket daemon for board-k3
    const alias = 'board-k3'
    const muxSock = join(muxHome, 'sock', `${alias}.sock`)
    const receivedInputs: string[] = []
    const gateState: { latest: { token: string, note: string } | null } = { latest: null }
    const fakeMux = createNetServer(socket => {
      const decoder = new FrameDecoder()
      socket.on('data', chunk => {
        for (const msg of decoder.push(chunk)) {
          if (msg.type === 'hello') {
            socket.write(encodeMessage({ type: 'hello_ack', alias, device: '/dev/ttyUSB0', baud: 115200, transport: 'serial', capabilities: ['input-gate'] }))
            socket.write(encodeMessage({ type: 'history', lines: ['\x1b[32mK3 Boot OK\x1b[0m'] }))
          } else if (msg.type === 'input') {
            receivedInputs.push(Buffer.from(String(msg.data), 'base64').toString('utf8'))
          } else if (msg.type === 'gate_set') {
            gateState.latest = { token: String(msg.token), note: String(msg.note) }
            socket.write(encodeMessage({ type: 'gate_ack', enabled: true }))
          } else if (msg.type === 'gate_clear') {
            gateState.latest = null
            socket.write(encodeMessage({ type: 'gate_ack', enabled: false }))
          }
        }
      })
    })
    await new Promise<void>(resolveListen => fakeMux.listen(muxSock, resolveListen))
    writeFileSync(join(muxHome, 'run', `${alias}.json`), JSON.stringify({
      alias,
      device: '/dev/ttyUSB0',
      baud: 115200,
      pid: process.pid,
      socket: muxSock,
    }))

    // Create a second dummy third-party console module in temp dir
    const altModDir = join(root, 'console-alt')
    mkdirSync(join(altModDir, 'ui'), { recursive: true })
    writeFileSync(join(altModDir, 'manifest.json'), JSON.stringify({
      id: 'console-alt',
      name: 'Alt Console',
      category: 'console',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.console@1'],
      capabilities: ['console-backend'],
      ui: { title: 'Alt Console', consoleView: { label: '扩展终端', entry: 'ui/index.html' } },
    }))
    writeFileSync(join(altModDir, 'index.mjs'), `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', l => {
  if (!l.trim()) return
  const m = JSON.parse(l)
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }) + '\\n')
})
`)
    writeFileSync(join(altModDir, 'ui', 'index.html'), '<!doctype html><html><body>alt</body></html>')

    const svc = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: managedDir,
      stateDir: root,
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })

    const port = await new Promise<number>((resolvePort, reject) => {
      const s = createNetServer()
      s.once('error', reject)
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port
        s.close(() => resolvePort(p))
      })
    })
    const server = await serve(svc, { port, socketPath: join(root, 'console.sock'), uiDir: null })

    const isolatedBinDir = join(root, 'isolated-bin')
    mkdirSync(isolatedBinDir, { recursive: true })
    symlinkSync(process.execPath, join(isolatedBinDir, 'node'))

    const prevPath = process.env.PATH
    try {
      // Isolate child PATH so host-installed `serial-mux` (e.g. ~/.local/bin) does not shadow managed venv detection.
      process.env.PATH = isolatedBinDir
      // 1. Install official console-serial-mux (enabled because no console module is active yet)
      const muxMod = await svc.installModule('user:troy', {
        localPath: CONSOLE_SERIAL_MUX_HUB_DIR!,
        mode: 'link',
      })
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      expect(muxMod.enabled).toBe(true)
      expect(muxMod.manifest.category).toBe('console')
      expect(muxMod.manifest.ui?.consoleView?.entry).toBe('ui/index.html')

      // Configure serialMuxHome to our fake mux home & disable autoInstall
      svc.saveModuleConfig('user:troy', 'console-serial-mux', {
        serialMuxHome: muxHome,
        autoInstall: false,
      })

      // Dynamic UI actions: when managed venv binary exists -> shows "更新 serial-mux";
      // when using configured/system binary -> hides update button completely!
      const managedBinDir = join(root, 'module-data', 'console-serial-mux', 'serial-mux', '.venv', 'bin')
      mkdirSync(managedBinDir, { recursive: true })
      const fakeManagedBin = join(managedBinDir, 'serial-mux')
      writeFileSync(fakeManagedBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      svc.saveModuleConfig('user:troy', 'console-serial-mux', {
        serialMuxHome: muxHome,
        autoInstall: false,
        serialMuxBin: '',
      })
      const waitActions = async (pred: (actions: Array<{ id: string, label: string }>) => boolean) => {
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
          const actions = svc.module('console-serial-mux').actions ?? []
          if (pred(actions)) return actions
          await new Promise(r => setTimeout(r, 40))
        }
        throw new Error(`Timed out waiting for dynamic actions; got ${JSON.stringify(svc.module('console-serial-mux').actions)}`)
      }
      const managedActions = await waitActions(a => a.some(x => x.id === 'install-mux' && x.label === '更新 serial-mux'))
      expect(managedActions.map(a => a.label)).toContain('更新 serial-mux')

      // Switch to pre-installed external binary -> update button disappears
      const fakeSystemBin = join(root, 'system-serial-mux')
      writeFileSync(fakeSystemBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      svc.saveModuleConfig('user:troy', 'console-serial-mux', {
        serialMuxHome: muxHome,
        autoInstall: false,
        serialMuxBin: fakeSystemBin,
      })
      const systemActions = await waitActions(a => !a.some(x => x.id === 'install-mux'))
      expect(systemActions.map(a => a.id)).toEqual(['env-status'])

      // Wait for ConsoleBackendBridge to receive online alias via SSE
      const waitOnline = async (expected: boolean) => {
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          const b = svc.boards().find(item => item.name === alias)
          if (b && b.chips[0]?.online === expected) return
          await new Promise(r => setTimeout(r, 60))
        }
        throw new Error(`Timed out waiting for online=${expected}`)
      }

      svc.addBoard('user:troy', {
        name: alias,
        chips: [{ die: 'die0', serialPath: '/dev/ttyUSB0', alias }],
      })
      await waitOnline(true)

      // Lock board -> sets gate via ConsoleBackendBridge (syncGates runs asynchronously after lock)
      const lockRes = await svc.lock(alias, 'user:troy', 'console bridge test')
      const gateDeadline = Date.now() + 3000
      while (!gateState.latest && Date.now() < gateDeadline) {
        await new Promise(r => setTimeout(r, 25))
      }
      expect(gateState.latest).not.toBeNull()
      expect(gateState.latest?.note).toContain('user:troy')
      expect(gateState.latest?.token).toBeTruthy()

      // Read SSE /api/console (stripped ANSI) vs /api/console?raw=1 (preserved ANSI)
      const readHistoryEvent = async (queryStr: string): Promise<string[]> => {
        const ctrl = new AbortController()
        const res = await fetch(`http://127.0.0.1:${port}/api/console?${queryStr}`, { signal: ctrl.signal })
        expect(res.status).toBe(200)
        const reader = res.body!.getReader()
        const dec = new TextDecoder()
        let text = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          text += dec.decode(value, { stream: true })
          const m = text.match(/event: history\ndata: ([^\n]+)/)
          if (m) {
            ctrl.abort()
            return JSON.parse(m[1]!) as string[]
          }
        }
        throw new Error('no history event')
      }

      const stripped = await readHistoryEvent(`board=${alias}`)
      expect(stripped).toEqual(['K3 Boot OK'])
      const raw = await readHistoryEvent(`board=${alias}&raw=1`)
      expect(raw).toEqual(['\x1b[32mK3 Boot OK\x1b[0m'])

      // Send input through /api/send -> routed through ConsoleBackendBridge to fake serial-mux
      await svc.send(alias, { holder: 'user:troy', token: lockRes.token }, { text: 'ls', newline: true, timeoutMs: 0 })
      const inputDeadline = Date.now() + 3000
      while (!receivedInputs.some(x => x.includes('ls')) && Date.now() < inputDeadline) {
        await new Promise(r => setTimeout(r, 20))
      }
      expect(receivedInputs.some(x => x.includes('ls'))).toBe(true)

      // 2. Installing a second console-backend module does NOT preempt the active console backend
      const altMod = await svc.installModule('user:troy', { localPath: altModDir, mode: 'link' })
      expect(altMod.enabled).toBe(false)
      expect(svc.module('console-serial-mux').enabled).toBe(true)

      // 2b. A non-backend console module (e.g. nyterm) COEXISTS with console-serial-mux without disabling it
      const nytermDir = join(root, 'console-nyterm')
      mkdirSync(join(nytermDir, 'ui'), { recursive: true })
      writeFileSync(join(nytermDir, 'manifest.json'), JSON.stringify({
        id: 'console-nyterm',
        name: 'nyterm',
        category: 'console',
        version: '0.1.0',
        entry: 'node index.mjs',
        contracts: ['lab.console@1'],
        ui: { title: 'nyterm', consoleView: { label: 'nyterm', entry: 'ui/index.html' } },
      }))
      writeFileSync(join(nytermDir, 'index.mjs'), `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', l => {
  if (!l.trim()) return
  const m = JSON.parse(l)
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }) + '\\n')
})
`)
      writeFileSync(join(nytermDir, 'ui', 'index.html'), '<!doctype html><html><body>nyterm</body></html>')
      const nytermMod = await svc.installModule('user:troy', { localPath: nytermDir, mode: 'link' })
      expect(nytermMod.enabled).toBe(true)
      expect(svc.module('console-serial-mux').enabled).toBe(true)

      // 3. Toggling the second console-backend module ON disables the first backend, while nyterm stays enabled!
      const switched = svc.toggleModule('user:troy', 'console-alt', true)
      expect(switched.enabled).toBe(true)
      expect(svc.module('console-serial-mux').enabled).toBe(false)
      expect(svc.module('console-nyterm').enabled).toBe(true)

      // 4. Disabling all console-backend modules leaves activeConsoleModule() null even while nyterm is enabled
      svc.toggleModule('user:troy', 'console-alt', false)
      expect(svc.module('console-nyterm').enabled).toBe(true)
      expect(svc.modulesManager.activeConsoleModule()).toBeNull()
      expect(svc.boards().find(b => b.name === alias)?.chips[0]?.online).toBe(false)
      await expect(svc.openConsole(alias)).rejects.toThrow(/没有启用的控制台模块/)

      // 5. Explicit exclusiveGroup enforces mutual exclusion across arbitrary modules
      const groupADir = join(root, 'grp-a')
      const groupBDir = join(root, 'grp-b')
      for (const [dir, id] of [[groupADir, 'tools-grp-a'], [groupBDir, 'tools-grp-b']] as const) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
          id,
          name: id,
          category: 'tools',
          version: '0.1.0',
          entry: 'node index.mjs',
          contracts: ['lab.telemetry@1'],
          exclusiveGroup: 'custom-slot-driver',
        }))
        writeFileSync(join(dir, 'index.mjs'), `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', l => { if (l.trim()) { const m = JSON.parse(l); if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }) + '\\n') } })
`)
      }
      const modA = await svc.installModule('user:troy', { localPath: groupADir, mode: 'link' })
      const modB = await svc.installModule('user:troy', { localPath: groupBDir, mode: 'link' })
      expect(modA.enabled).toBe(true)
      expect(modB.enabled).toBe(false)
      svc.toggleModule('user:troy', 'tools-grp-b', true)
      expect(svc.module('tools-grp-b').enabled).toBe(true)
      expect(svc.module('tools-grp-a').enabled).toBe(false)
    } finally {
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      await server.close()
      svc.modulesManager.stopAll()
      await new Promise<void>(resolveClose => fakeMux.close(() => resolveClose()))
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('startBoardd only migrates legacy local modules when BOARDS_MODULES_DIR is explicitly set', async () => {
    const { startBoardd } = await import('../src/server/main.ts')
    const prevEnv = process.env.BOARDS_MODULES_DIR
    const stateA = mkdtempSync(join(tmpdir(), 'boardd-nomod-'))
    const stateB = mkdtempSync(join(tmpdir(), 'boardd-envmod-'))
    const customHub = mkdtempSync(join(tmpdir(), 'boardd-custom-hub-'))
    const modDir = join(customHub, 'tools', 'env-demo')
    mkdirSync(modDir, { recursive: true })
    writeFileSync(join(modDir, 'manifest.json'), JSON.stringify({
      id: 'tools-env-demo',
      name: 'Env Demo',
      category: 'tools',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.telemetry@1'],
    }))
    writeFileSync(join(modDir, 'index.mjs'), `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
rl.on('line', line => { if (line.trim()) { const m = JSON.parse(line); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }) + '\\n') } })
`)

    let boarddA: Awaited<ReturnType<typeof startBoardd>> | null = null
    let boarddB: Awaited<ReturnType<typeof startBoardd>> | null = null
    try {
      delete process.env.BOARDS_MODULES_DIR
      const portA = await freePort()
      boarddA = await startBoardd({ stateDir: stateA, port: portA, uiDir: null, updateDriver: null })
      const resA = await fetch(`http://127.0.0.1:${portA}/api/modules`)
      const jsonA = await resA.json() as { modules: Array<{ manifest: { id: string } }> }
      expect(jsonA.modules).toEqual([])

      process.env.BOARDS_MODULES_DIR = customHub
      const portB = await freePort()
      boarddB = await startBoardd({ stateDir: stateB, port: portB, uiDir: null, updateDriver: null })
      const resB = await fetch(`http://127.0.0.1:${portB}/api/modules`)
      const jsonB = await resB.json() as { modules: Array<{ manifest: { id: string } }> }
      expect(jsonB.modules.map(m => m.manifest.id)).toEqual(['tools-env-demo'])
    } finally {
      if (prevEnv === undefined) delete process.env.BOARDS_MODULES_DIR
      else process.env.BOARDS_MODULES_DIR = prevEnv
      if (boarddA) await boarddA.close()
      if (boarddB) await boarddB.close()
      rmSync(stateA, { recursive: true, force: true })
      rmSync(stateB, { recursive: true, force: true })
      rmSync(customHub, { recursive: true, force: true })
    }
  })

  it('hot-switches console-backend: stops old backend aliases, restores boards & gates on new backend, and routes boards console/log', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const root = mkdtempSync(join(tmpdir(), 'console-hotswitch-'))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const managedDir = join(root, 'modules')

    const makeBackendModule = (id: string, banner: string, logFile: string) => {
      const dir = join(root, id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        id,
        name: id,
        category: 'console',
        version: '0.1.0',
        entry: 'node index.mjs',
        contracts: ['lab.console@1'],
        capabilities: ['console-backend'],
      }))
      writeFileSync(join(dir, 'index.mjs'), `
import { createServer } from 'node:http'
import { appendFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dataDir = process.env.BOARDS_MODULE_DATA_DIR || ${JSON.stringify(dir)}
const sock = join(dataDir, 'ipc.sock')
if (existsSync(sock)) unlinkSync(sock)
const logFile = ${JSON.stringify(logFile)}
const banner = ${JSON.stringify(banner)}
const rec = (ev) => appendFileSync(logFile, JSON.stringify(ev) + '\\n')

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://mod')
  if (req.method === 'GET' && url.pathname === '/console/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write('event: state\\ndata: ' + JSON.stringify({ online: ['k3-hot'] }) + '\\n\\n')
    return
  }
  if (req.method === 'GET' && url.pathname === '/console/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write('event: hello\\ndata: ' + JSON.stringify({ alias: url.searchParams.get('alias') || 'k3-hot', baud: 115200, transport: ${JSON.stringify(id)} }) + '\\n\\n')
    res.write('event: history\\ndata: ' + JSON.stringify([banner]) + '\\n\\n')
    return
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    rec({ path: url.pathname, body })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (url.pathname === '/console/start') res.end(JSON.stringify({ alias: body.alias }))
    else if (url.pathname === '/console/stop-all') res.end(JSON.stringify({ stopped: ['k3-hot'] }))
    else res.end(JSON.stringify({ ok: true }))
  })
})
server.listen(sock, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: sock } }) + '\\n')
})
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`)
      return dir
    }

    const logA = join(root, 'a.jsonl')
    const logB = join(root, 'b.jsonl')
    const dirA = makeBackendModule('console-backend-a', 'HELLO FROM BACKEND A', logA)
    const dirB = makeBackendModule('console-backend-b', 'HELLO FROM BACKEND B', logB)

    const svc = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: managedDir,
      stateDir: root,
      hardware: {
        usb: () => [],
        serialAdapters: () => [{ link: '/dev/serial/by-path/hot-port-0', device: '/dev/ttyUSB0', usbPath: '1-1', usbInterface: '1-1:1.0' }],
        fastboot: { run: async () => '' },
      },
    })

    const readEvents = (file: string): Array<{ path: string, body: any }> => {
      try {
        return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
      } catch {
        return []
      }
    }
    const waitFor = async (pred: () => boolean, label: string) => {
      const deadline = Date.now() + 4000
      while (!pred() && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
      if (!pred()) throw new Error(`Timed out waiting for ${label}`)
    }

    try {
      svc.addBoard('user:troy', {
        name: 'k3-hot',
        chips: [{ die: 'die0', serialPath: '/dev/serial/by-path/hot-port-0', alias: 'k3-hot' }],
      })
      await svc.lock('k3-hot', 'user:troy', 'hot-switch test')

      // Install Backend A -> automatically receives /console/start and /console/gate via onConsoleBackendReady
      await svc.installModule('user:troy', { localPath: dirA, mode: 'link' })
      await waitFor(() => readEvents(logA).some(e => e.path === '/console/start'), 'backend A /console/start')
      await waitFor(() => readEvents(logA).some(e => e.path === '/console/gate' && e.body?.gate?.note?.includes('user:troy')), 'backend A /console/gate')
      expect(await svc.log('k3-hot')).toEqual(['HELLO FROM BACKEND A'])

      // Install Backend B (disabled initially) then hot-switch to Backend B without restarting BoardService
      const modB = await svc.installModule('user:troy', { localPath: dirB, mode: 'link' })
      expect(modB.enabled).toBe(false)
      svc.toggleModule('user:troy', 'console-backend-b', true)

      // Old Backend A receives /console/stop-all, New Backend B automatically gets /console/start + /console/gate
      await waitFor(() => readEvents(logA).some(e => e.path === '/console/stop-all'), 'backend A /console/stop-all')
      await waitFor(() => readEvents(logB).some(e => e.path === '/console/start' && e.body?.alias === 'k3-hot'), 'backend B /console/start')
      await waitFor(() => readEvents(logB).some(e => e.path === '/console/gate' && e.body?.gate?.note?.includes('user:troy')), 'backend B /console/gate')

      // boards console / log now automatically streams from Backend B!
      expect(await svc.log('k3-hot')).toEqual(['HELLO FROM BACKEND B'])
    } finally {
      svc.modulesManager.stopAll()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('removes a board contributed by an external module through the module bridge', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const root = mkdtempSync(join(tmpdir(), 'remote-remove-'))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const managedDir = join(root, 'modules')
    const dir = join(root, 'nyaterm-fake')
    mkdirSync(dir, { recursive: true })
    const logFile = join(root, 'calls.jsonl')
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      id: 'nyaterm-fake',
      name: 'nyaterm-fake',
      category: 'boards',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: [],
      capabilities: ['external-boards'],
    }))
    writeFileSync(join(dir, 'index.mjs'), `
import { createServer } from 'node:http'
import { appendFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dataDir = process.env.BOARDS_MODULE_DATA_DIR || ${JSON.stringify(dir)}
const sock = join(dataDir, 'ipc.sock')
if (existsSync(sock)) unlinkSync(sock)
const logFile = ${JSON.stringify(logFile)}
const rec = (ev) => appendFileSync(logFile, JSON.stringify(ev) + '\\n')
let ports = [
  { id: 'COM5', alias: 'COM5' },
  { id: 'COM9', alias: 'COM9' },
]

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://mod')
  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write(': hi\\n\\n')
    return
  }
  if (req.method === 'GET' && url.pathname === '/boards') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ boards: ports.map(port => ({
      name: 'nyaterm-' + port.id,
      slot: 'nyaterm/' + port.id,
      serial: null,
      product: null,
      baseMac: null,
      soc: null,
      notes: null,
      source: 'remote',
      mode: 'normal',
      lastSeenAt: null,
      chips: [],
      lease: null,
      waiters: [],
      lab: null,
      remote: { moduleId: 'nyaterm-fake', peerId: 'nyaterm-fake', peerLabel: 'nyaterm', remoteBoard: port.id, remoteSlot: null, connected: true, canReset: false, canFastboot: false, permissions: { consoleRead: true, control: false, ramBoot: false, flash: false, steal: false } },
    })) }))
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    rec({ path: url.pathname, body })
    if (req.method === 'POST' && url.pathname === '/boards/remove') {
      if (body.board === 'nyaterm-COM9') {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ error: 'unknown route' }))
      }
      ports = ports.filter(port => 'nyaterm-' + port.id !== body.board)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ ok: true }))
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
})
server.listen(sock, () => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/ipcReady', params: { ipcSocket: sock } }) + '\\n')
})
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`)

    const svc = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: managedDir,
      stateDir: root,
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
      },
    })
    const readEvents = (): Array<{ path: string, body: any }> => {
      try {
        return readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
      } catch {
        return []
      }
    }
    const waitFor = async (pred: () => boolean, label: string) => {
      const deadline = Date.now() + 4000
      while (!pred() && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
      if (!pred()) throw new Error(`Timed out waiting for ${label}`)
    }

    try {
      await svc.installModule('user:troy', { localPath: dir, mode: 'link' })
      await waitFor(() => svc.boards().some(b => b.name === 'nyaterm-COM5'), 'external boards to sync')
      expect(svc.boards().filter(b => b.remote?.moduleId === 'nyaterm-fake').map(b => b.name).sort()).toEqual(['nyaterm-COM5', 'nyaterm-COM9'])

      await svc.removeBoard('user:troy', 'nyaterm-COM5')
      expect(svc.boards().some(b => b.name === 'nyaterm-COM5')).toBe(false)
      expect(readEvents().some(e => e.path === '/boards/remove' && e.body?.board === 'nyaterm-COM5' && e.body?.holder === 'user:troy')).toBe(true)
      expect(svc.history().actions.some(a => a.board === 'nyaterm-COM5' && a.kind === 'remove')).toBe(true)

      // A module without a remove route reports a clear error and keeps its board.
      await expect(svc.removeBoard('user:troy', 'nyaterm-COM9')).rejects.toThrow(/不支持移除板子/)
      expect(svc.boards().some(b => b.name === 'nyaterm-COM9')).toBe(true)
    } finally {
      svc.modulesManager.stopAll()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
