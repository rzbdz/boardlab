import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('generic external lab module', () => {
  it('mounts a boardctrl-shaped module and records lease, reset, console and send actions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'boardctrl-contract-'))
    roots.push(root)
    const modulesDir = join(root, 'modules', 'fake-boardctrl')
    mkdirSync(modulesDir, { recursive: true })
    const fakeModule = join(root, 'fake-boardctrl-module.mjs')
    writeFileSync(fakeModule, readFileSync(new URL('./fakes/boardctrl-module.mjs', import.meta.url)))
    chmodSync(fakeModule, 0o755)
    writeFileSync(join(modulesDir, 'manifest.json'), JSON.stringify({
      id: 'fake-boardctrl', name: 'Fake Boardctrl', category: 'lab', version: '0.1.0', entry: `node ${fakeModule}`,
      contracts: ['lab.inventory@1'], capabilities: ['external-boards'],
    }))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const bench = new Bench([])
    const options = bench.options(db, { modulesDir: join(root, 'modules') })
    options.managedModulesDir = join(root, 'managed')
    options.stateDir = root
    options.socketPath = join(root, 'boardd.sock')
    const service = new BoardService(options)
    const waitForBoard = async () => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        if (service.boards().some(board => board.name === 'fake-boardctrl-s1')) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('fake boardctrl module did not publish a board')
    }
    try {
      await waitForBoard()
      const lock = await service.lock('fake-boardctrl-s1', 'user:troy', 'boardctrl contract')
      await service.reset('fake-boardctrl-s1', { holder: 'user:troy', token: lock.token })
      const session = await service.openConsole('fake-boardctrl-s1')
      expect(session.history).toEqual(['fake boot'])
      session.close()
      const result = await service.send('fake-boardctrl-s1', { holder: 'user:troy', token: lock.token }, { text: 'version' })
      expect(result.output).toBe('fake output')
      const history = service.history(20).actions.map(action => action.kind)
      expect(history).toEqual(expect.arrayContaining(['lock', 'reset', 'send']))
      await service.unlockTarget('fake-boardctrl-s1', { holder: 'user:troy', token: lock.token })
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  })
})
