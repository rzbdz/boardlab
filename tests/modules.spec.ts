import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ProcessProvider } from '../src/server/modules/process-provider.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'modules-test-'))
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('ProcessProvider', () => {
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
    try {
      provider.start()
      expect(provider.running).toBe(true)
      expect(typeof provider.pid).toBe('number')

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
      id: 'power-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'power',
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
      expect(list[0]?.manifest.id).toBe('power-home-assistant')
      expect(list[0]?.enabled).toBe(true)
      expect(list[0]?.running).toBe(true)

      // Test action
      const actionRes = await manager.runAction('power-home-assistant', 'test')
      expect(actionRes).toEqual({ ok: true, message: 'connected' })

      // Save and retrieve config
      manager.saveConfig('power-home-assistant', { url: 'http://ha.local:8123' })
      expect(manager.getConfig('power-home-assistant')).toEqual({ url: 'http://ha.local:8123' })

      // Toggle off
      expect(manager.toggle('power-home-assistant', false)).toBe(false)
      expect(manager.list()[0]?.enabled).toBe(false)
      expect(manager.list()[0]?.running).toBe(false)

      // Toggle on
      expect(manager.toggle('power-home-assistant', true)).toBe(true)
      expect(manager.list()[0]?.enabled).toBe(true)
      expect(manager.list()[0]?.running).toBe(true)
    } finally {
      manager.stopAll()
      db.close()
    }
  })

  it('routes target power invocation through out-of-process provider when explicitly bound', async () => {
    const modulesRoot = join(tempDir, 'modules-route')
    const haDir = join(modulesRoot, 'power', 'home-assistant')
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
      id: 'power-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'power',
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
      registry.bind('board-mod', 'lab.power@1', 'power-home-assistant')

      const provider = registry.resolve('board-mod', 'lab.power@1')?.provider
      expect(provider?.id).toBe('power-home-assistant')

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

  it('disabling power-home-assistant hides HA slots, boards, and targets while leaving custom slots working', async () => {
    const modulesRoot = join(tempDir, 'modules-ha-disable')
    const haDir = join(modulesRoot, 'power', 'home-assistant')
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
      id: 'power-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'power',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }))

    const { BoardService } = await import('../src/server/service.ts')
    const db = openDatabase(join(tempDir, 'ha-disable.sqlite'))
    let resetCount = 0
    const svc = new BoardService({
      db,
      modulesDir: modulesRoot,
      ha: {
        verify: async () => 'ok',
        call: async () => { resetCount++ },
        discover: async () => ({ devices: [], slots: [], unassigned: [] }),
      },
      mux: {
        open: async () => { throw new Error('unused') },
        gate: async () => {},
        online: () => false,
        stopAll: async () => [],
        start: async (_a, alias) => alias,
        stop: async () => {},
      },
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
        scripts: { run: async () => ({ code: 0, output: 'script ok', timedOut: false }) },
      },
    })

    try {
      db.prepare(`INSERT INTO settings(key, value) VALUES('ha.url', 'http://ha.test:8123'), ('ha.token', 'tok')`).run()
      svc.confirmSlots('user:troy', [
        { slot: 0, resetEntity: 'switch.board_0_reset', fastbootEntity: 'button.board_0_fastboot_mode' },
        { slot: 1, resetEntity: 'switch.board_1_reset', fastbootEntity: 'button.board_1_fastboot_mode' },
      ])
      svc.saveScriptSlot('user:troy', { slot: 4, label: '米家插座-gemini', resetScript: '#!/bin/sh\necho ok' })
      svc.addBoard('user:troy', { name: 'ha-board', slot: 1 })
      svc.addBoard('user:troy', { name: 'script-board', slot: 4 })

      await svc.lock('ha-board', 'user:troy', 'test')
      await svc.lock('script-board', 'user:troy', 'test')

      // Enabled: both HA slots (including empty slot 0) and custom slot 4 are visible
      expect(svc.slots().map(s => s.slot)).toEqual([0, 1, 4])
      expect(svc.boards().map(b => b.name)).toEqual(['ha-board', 'script-board'])
      await svc.reset('ha-board', { holder: 'user:troy' })
      expect(resetCount).toBe(0)

      // Disable HA module: HA slots (0, 1) and HA board completely disappear, only custom slot 4 & script-board remain
      const disabled = svc.toggleModule('user:troy', 'power-home-assistant', false)
      expect(disabled.enabled).toBe(false)
      expect(disabled.running).toBe(false)
      expect(svc.slots().map(s => s.slot)).toEqual([4])
      expect(svc.boards().map(b => b.name)).toEqual(['script-board'])
      const stDisabled = svc.state('user:troy')
      expect(stDisabled.slots.filter(s => !stDisabled.boards.some(b => b.slot === s.slot))).toEqual([])
      expect((await svc.targets()).map(t => t.id)).not.toContain('ha-board')
      expect((await svc.targets()).map(t => t.id)).not.toContain('slot:0')
      await expect(svc.target('ha-board')).rejects.toThrow(/没有/)
      await expect(svc.reset('ha-board', { holder: 'user:troy' })).rejects.toThrow(/没有这块板/)
      await svc.reset('script-board', { holder: 'user:troy' })

      // Re-enable HA module: HA slots and board reappear and work again
      const enabled = svc.toggleModule('user:troy', 'power-home-assistant', true)
      expect(enabled.enabled).toBe(true)
      expect(svc.slots().map(s => s.slot)).toEqual([0, 1, 4])
      expect(svc.boards().map(b => b.name)).toEqual(['ha-board', 'script-board'])
      await svc.reset('ha-board', { holder: 'user:troy' })

      const actions = svc.history(10).actions
      expect(actions.some(a => a.kind === 'module-disable' && a.detail === 'power-home-assistant')).toBe(true)
      expect(actions.some(a => a.kind === 'module-enable' && a.detail === 'power-home-assistant')).toBe(true)
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it('runs custom-slots out-of-process module, syncs config, and hides custom slots when disabled', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const db = openDatabase(join(tempDir, 'custom-slots.sqlite'))
    let inProcessScriptCalls = 0
    const svc = new BoardService({
      db,
      modulesDir: '/home/troy/repo/boardlab-modules',
      ha: {
        verify: async () => 'ok',
        call: async () => {},
        discover: async () => ({ devices: [], slots: [], unassigned: [] }),
      },
      mux: {
        open: async () => { throw new Error('unused') },
        gate: async () => {},
        online: () => false,
        stopAll: async () => [],
        start: async (_a, alias) => alias,
        stop: async () => {},
      },
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
        scripts: { run: async () => { inProcessScriptCalls++; return { code: 0, output: 'in-process', timedOut: false } } },
      },
    })

    try {
      const mods = svc.modules()
      expect(mods.map(m => m.manifest.id)).toContain('power-custom-slots')
      expect(mods.find(m => m.manifest.id === 'power-custom-slots')?.running).toBe(true)

      svc.saveScriptSlot('user:troy', {
        slot: 4,
        label: '米家插座-gemini',
        resetScript: '#!/bin/sh\necho "reset:$BOARDS_SLOT:$BOARDS_ACTION:$BOARDS_BOARD"',
        fastbootScript: '#!/bin/sh\necho "fb:$BOARDS_SLOT:$BOARDS_ACTION:$BOARDS_BOARD"',
      })
      svc.addBoard('user:troy', { name: 'gemini', slot: 4 })
      await svc.lock('gemini', 'user:troy', 'test custom module')

      // Module config reflects saved custom slot
      const cfg = svc.moduleConfig('power-custom-slots')
      expect(cfg.config.slots).toEqual([
        expect.objectContaining({ slot: 4, label: '米家插座-gemini' }),
      ])

      // Reset and fastboot execute through out-of-process power-custom-slots module (not in-process runner)
      await svc.reset('gemini', { holder: 'user:troy' })
      await svc.fastboot('gemini', { holder: 'user:troy' })
      expect(inProcessScriptCalls).toBe(0)
      const recent = svc.history(10).actions
      expect(recent.find(a => a.kind === 'reset' && a.board === 'gemini')?.message).toBe('reset:4:reset:gemini')
      expect(recent.find(a => a.kind === 'fastboot' && a.board === 'gemini')?.message).toBe('fb:4:fastboot:gemini')

      // Non-zero exit code from script surfaces as hardware error
      svc.saveScriptSlot('user:troy', {
        slot: 5,
        label: 'failing-slot',
        resetScript: '#!/bin/sh\necho boom\nexit 2',
      })
      svc.addBoard('user:troy', { name: 'bad-board', slot: 5 })
      await svc.lock('bad-board', 'user:troy', 'test fail')
      await expect(svc.reset('bad-board', { holder: 'user:troy' })).rejects.toThrow(/脚本退出码 2：boom/)

      // Disable power-custom-slots: custom slots and boards disappear, saving/removing custom slots is rejected
      const off = svc.toggleModule('user:troy', 'power-custom-slots', false)
      expect(off.enabled).toBe(false)
      expect(svc.slots()).toEqual([])
      expect(svc.boards()).toEqual([])
      expect(() => svc.saveScriptSlot('user:troy', { slot: 6, resetScript: '#!/bin/sh\necho x' })).toThrow(/自定义槽位模块已禁用/)
      expect(() => svc.removeScriptSlot('user:troy', 4)).toThrow(/自定义槽位模块已禁用/)

      // Re-enable power-custom-slots: slots & boards return
      const on = svc.toggleModule('user:troy', 'power-custom-slots', true)
      expect(on.enabled).toBe(true)
      expect(svc.slots().map(s => s.slot)).toEqual([4, 5])
      expect(svc.boards().map(b => b.name)).toEqual(['gemini', 'bad-board'])
      await svc.reset('gemini', { holder: 'user:troy' })
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  })

  it('exposes module list, config, action, and toggle endpoints over HTTP/Unix socket via BoardsClient', async () => {
    const modulesRoot = join(tempDir, 'modules-http')
    const haDir = join(modulesRoot, 'power', 'home-assistant')
    mkdirSync(haDir, { recursive: true })
    writeFileSync(join(haDir, 'index.mjs'), `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'action/test') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, url: msg.params?.config?.url } }) + '\\n');
  } else if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: 'ok' } }) + '\\n');
  }
});
`)
    writeFileSync(join(haDir, 'manifest.json'), JSON.stringify({
      id: 'power-home-assistant',
      name: 'Home Assistant 电源控制',
      category: 'power',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.power@1'],
    }))

    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient } = await import('../src/shared/client.ts')
    const db = openDatabase(join(tempDir, 'http-mod.sqlite'))
    const sock = join(tempDir, 'boardd.sock')
    const svc = new BoardService({
      db,
      modulesDir: modulesRoot,
      ha: {
        verify: async () => 'ok',
        call: async () => {},
        discover: async () => ({ devices: [], slots: [], unassigned: [] }),
      },
      mux: {
        open: async () => { throw new Error('unused') },
        gate: async () => {},
        online: () => false,
        stopAll: async () => [],
        start: async (_a, alias) => alias,
        stop: async () => {},
      },
      hardware: {
        usb: () => [],
        serialAdapters: () => [],
        fastboot: { run: async () => '' },
        scripts: { run: async () => ({ code: 0, output: '', timedOut: false }) },
      },
    })
    const server = await serve(svc, { port: 0, socketPath: sock, uiDir: null })
    const client = new BoardsClient(sock, 'user:troy')

    try {
      svc.confirmSlots('user:troy', [{ slot: 0, resetEntity: 'switch.board_0_reset', fastbootEntity: null }])
      svc.saveScriptSlot('user:troy', { slot: 4, label: '米家', resetScript: '#!/bin/sh\necho ok' })
      svc.addBoard('user:troy', { name: 'gemini', slot: 4 })

      const list = await client.modules()
      expect(list.modules).toHaveLength(1)
      expect(list.modules[0]?.manifest.id).toBe('power-home-assistant')

      const single = await client.module('power-home-assistant')
      expect(single.enabled).toBe(true)

      await client.saveModuleConfig('power-home-assistant', { url: 'http://ha.local:8123', token: 'secret-tok' })
      const cfg = await client.moduleConfig('power-home-assistant')
      expect(cfg.config.url).toBe('http://ha.local:8123')

      const actionRes = await client.runModuleAction('power-home-assistant', 'test')
      expect(actionRes).toEqual({ ok: true, url: 'http://ha.local:8123' })

      // Before disable: slot 0 (empty) + slot 4 (gemini)
      const before = await client.state()
      expect(before.slots.map(s => s.slot)).toEqual([0, 4])

      // Disable HA via HTTP API: slot 0 disappears, only slot 4 remains
      const disabled = await client.toggleModule('power-home-assistant', false)
      expect(disabled.enabled).toBe(false)
      const afterDisable = await client.state()
      expect(afterDisable.slots.map(s => s.slot)).toEqual([4])
      expect(afterDisable.boards.map(b => b.name)).toEqual(['gemini'])

      // Re-enable HA via HTTP API: slot 0 reappears
      const enabled = await client.toggleModule('power-home-assistant', true)
      expect(enabled.enabled).toBe(true)
      const afterEnable = await client.state()
      expect(afterEnable.slots.map(s => s.slot)).toEqual([0, 4])
    } finally {
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  })
})
