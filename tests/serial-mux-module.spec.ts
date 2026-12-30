import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import type { ConsoleBackendBridge } from '../src/server/modules/console-bridge.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'

interface ModuleState { gates: Record<string, { token: string, note: string }>, input: Array<{ alias: string, text: string, token: string | null }> }

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function waitFor<T>(read: () => T | Promise<T>, check: (value: T) => boolean, label: string): Promise<T> {
  const deadline = Date.now() + 5000
  for (;;) {
    const value = await read()
    if (check(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: ${JSON.stringify(value)}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

describe('console-backend module process', () => {
  it('follows the lock with the input gate and sends the holder\'s text with the gate token', async () => {
    const root = mkdtempSync(join(tmpdir(), 'serial-mux-module-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const moduleDir = join(root, 'modules', 'console-serial-mux')
    mkdirSync(moduleDir, { recursive: true })
    copyFileSync(new URL('./fakes/console-serial-mux-module.mjs', import.meta.url), join(moduleDir, 'index.mjs'))
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
      id: 'console-serial-mux', name: 'Fake serial-mux', category: 'console', version: '0.1.0', entry: `${process.execPath} index.mjs`,
      contracts: ['lab.console@1'], capabilities: ['console-backend'],
    }))
    const db = openDatabase(join(root, 'boards.sqlite'))
    const options = new Bench([]).options(db, { modulesDir: join(root, 'modules') })
    options.console = undefined
    options.managedModulesDir = join(root, 'managed')
    options.stateDir = root
    options.socketPath = join(root, 'boardd.sock')
    const service = new BoardService(options)
    cleanups.push(async () => {
      await service.modulesManager.stopAll()
      db.close()
    })
    const moduleState = () => new Promise<ModuleState>((resolve, reject) => {
      const backend = service.modulesManager.activeConsoleBackend() as ConsoleBackendBridge
      request({ socketPath: backend.socketPath, path: '/state' }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => resolve(JSON.parse(text)))
      }).on('error', reject).end()
    })

    service.addBoard('user:troy', { name: 'fake-console', chips: [{ die: 'die0', serialPath: '/dev/fake', alias: 'fake-console' }] })
    await waitFor(() => service.board('fake-console').chips[0]!.online && service.modulesManager.activeConsoleBackend() !== null,
      online => online, 'the module to report the port online')

    const lock = await service.lock('fake-console', 'user:troy', '串口调试')
    await service.syncGates('fake-console')
    expect((await moduleState()).gates).toEqual({ 'fake-console': { token: lock.gateToken, note: 'user:troy 正在使用 fake-console（串口调试）' } })

    const session = await service.openConsole('fake-console')
    expect(session.history).toEqual(['fake serial boot'])
    session.close()

    await service.send('fake-console', { holder: 'user:troy', token: lock.token }, { text: 'help', timeoutMs: 50 })
    const state = await waitFor(moduleState, value => value.input.length > 0, 'the module to receive the text')
    expect(state.input).toEqual([{ alias: 'fake-console', text: 'help\n', token: lock.gateToken }])

    await service.unlockTarget('fake-console', { holder: 'user:troy', token: lock.token })
    await service.syncGates('fake-console')
    expect((await moduleState()).gates).toEqual({})
  }, 20_000)
})
