import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('console-serial-mux mainline module target', () => {
  it('uses the generic console-backend IPC through boardd lease gates and SSE history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'serial-mux-module-'))
    roots.push(root)
    const modulesDir = join(root, 'modules', 'console-serial-mux')
    mkdirSync(modulesDir, { recursive: true })
    const fakeModule = join(root, 'console-serial-mux-module.mjs')
    writeFileSync(fakeModule, readFileSync(new URL('./fakes/console-serial-mux-module.mjs', import.meta.url)))
    writeFileSync(join(modulesDir, 'manifest.json'), JSON.stringify({
      id: 'console-serial-mux', name: 'Fake serial-mux', category: 'console', version: '0.1.0', entry: `node ${fakeModule}`,
      contracts: ['lab.console@1'], capabilities: ['console-backend'],
    }))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const bench = new Bench([])
    const options = bench.options(db, { modulesDir: join(root, 'modules') })
    options.console = undefined
    options.managedModulesDir = join(root, 'managed')
    options.stateDir = root
    options.socketPath = join(root, 'boardd.sock')
    const service = new BoardService(options)
    const waitForOnline = async () => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        const board = service.boards().find(item => item.name === 'fake-console')
        if (service.modulesManager.activeConsoleBackend() && board?.chips[0]?.online) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('console-serial-mux module did not publish an online alias')
    }
    try {
      service.addBoard('user:troy', { name: 'fake-console', chips: [{ die: 'die0', serialPath: '/dev/fake', alias: 'fake-serial' }] })
      await waitForOnline()
      const lock = await service.lock('fake-console', 'user:troy', 'serial console')
      const session = await service.openConsole('fake-console')
      expect(session.history).toEqual(['fake serial boot'])
      session.close()
      await service.send('fake-console', { holder: 'user:troy', token: lock.token }, { text: 'help' })
      await service.unlockTarget('fake-console', { holder: 'user:troy', token: lock.token })
      expect(service.history(20).actions.map(action => action.kind)).toEqual(expect.arrayContaining(['lock', 'send', 'unlock']))
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  })
})
