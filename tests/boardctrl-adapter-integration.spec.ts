import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '../src/server/db.ts'
import { BoardService } from '../src/server/service.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
  if (!check()) throw new Error(`timed out waiting for ${label}`)
}

describe('boardctrl external module integration', () => {
  it('serves a remote board through BoardService lease, controls, log and console history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'boardctrl-module-integration-'))
    roots.push(root)
    const moduleDir = join(root, 'fake-boardctrl')
    mkdirSync(moduleDir, { recursive: true })
    const fakeModule = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'boardctrl-module.mjs')
    copyFileSync(fakeModule, join(moduleDir, 'index.mjs'))
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
      id: 'fake-boardctrl', name: 'Fake Boardctrl', category: 'boards', version: '0.1.0',
      entry: 'node index.mjs', contracts: [], capabilities: ['external-boards', 'console-backend'],
    }))
    const db = openDatabase(join(root, 'state.sqlite'))
    const service = new BoardService({
      db,
      modulesDir: null,
      managedModulesDir: join(root, 'modules'),
      stateDir: root,
      ha: { verify: async () => 'ok', call: async () => {}, discover: async () => ({ devices: [], slots: [], unassigned: [] }) },
      mux: {
        open: async () => { throw new Error('external board console must not use the local mux') },
        gate: async () => {}, online: () => false, stopAll: async () => [],
        start: async (_adapter, alias) => alias, stop: async () => {},
      },
      hardware: {
        usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' },
        scripts: { run: async () => ({ code: 0, output: '', timedOut: false }) },
      },
    })
    try {
      await service.installModule('user:test', { localPath: moduleDir, mode: 'link' })
      await waitFor(() => service.boards().some(board => board.name === 'fake-boardctrl-s1'), 'external board inventory')
      await waitFor(() => service.modulesManager.activeConsoleBackend() !== null, 'console-backend IPC attachment')
      const board = service.board('fake-boardctrl-s1')
      expect(board.remote?.moduleId).toBe('fake-boardctrl')
      expect(await service.log(board.name)).toEqual(['fake boot'])
      const consoleSession = await service.openConsole(board.name)
      expect(consoleSession.history).toEqual(['fake boot'])
      consoleSession.close()

      const lease = await service.lock(board.name, 'user:test', 'integration test')
      expect(lease.lease?.board).toBe(board.name)
      expect((await service.send(board.name, { holder: 'user:test', token: lease.token }, { text: 'help' })).output).toBe('fake output')
      expect((await service.fastbootStatus(board.name)).present).toBe(true)
      await service.reset(board.name, { holder: 'user:test', token: lease.token })
      await service.fastboot(board.name, { holder: 'user:test', token: lease.token })
      await service.unlockTarget(board.name, { holder: 'user:test', token: lease.token })

      const consoleBackend = service.modulesManager.activeConsoleBackend()
      expect(consoleBackend).not.toBeNull()
      await waitFor(() => consoleBackend?.online('fake-backend-s1') === true, 'console-backend online event')
      const localSession = await consoleBackend!.open('fake-backend-s1')
      expect(localSession.history).toEqual(['fake boot'])
      await consoleBackend!.gate('fake-backend-s1', { token: 'fixture-lease', note: 'user:test' })
      localSession.send('echo gated\n')
      localSession.close()
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  }, 15000)
})
