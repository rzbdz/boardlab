import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('out-of-process power providers', () => {
  it('routes reset and download through lab.power with lease, run and error history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'power-provider-'))
    roots.push(root)
    const moduleDir = join(root, 'modules', 'control-home-assistant')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), readFileSync(new URL('./fakes/power-provider-module.mjs', import.meta.url)))
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
      id: 'control-home-assistant', name: 'Fake power provider', category: 'control', version: '0.1.0', entry: 'node index.mjs', contracts: ['lab.power@1'],
    }))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const bench = new Bench([])
    const options = bench.options(db, { modulesDir: join(root, 'modules') })
    options.managedModulesDir = join(root, 'managed')
    options.stateDir = root
    options.socketPath = join(root, 'boardd.sock')
    const service = new BoardService(options)
    db.prepare("INSERT INTO settings(key, value) VALUES('ha.url', 'http://fake-ha'), ('ha.token', 'fake-token')").run()
    service.confirmSlots('user:troy', [{ slot: 1, resetEntity: 'switch.fake_reset', fastbootEntity: 'button.fake_fastboot' }])
    service.addBoard('user:troy', { name: 'power-board', slot: 1, chips: [{ alias: 'power-board', serialPath: '/dev/fake' }] })
    try {
      const lease = await service.lock('power-board', 'user:troy', 'power provider')
      await service.reset('power-board', { holder: 'user:troy', token: lease.token })
      await expect(service.fastboot('power-board', { holder: 'user:troy', token: lease.token })).rejects.toThrow(/fake download failure/)
      const history = service.history(20).actions
      expect(history.some(action => action.kind === 'reset' && action.ok)).toBe(true)
      expect(history.some(action => action.kind === 'fastboot' && !action.ok)).toBe(true)
      expect(service.runs(20).some(run => run.contract === 'lab.power@1' && run.status === 'succeeded')).toBe(true)
      await expect(service.reset('power-board', { holder: 'user:other' })).rejects.toThrow(/正被 user:troy 使用/)
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  })
})
