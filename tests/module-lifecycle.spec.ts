import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { ProcessProvider } from '../src/server/modules/process-provider.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'
import { RestartScheduler, type RestartOptions, type RestartTimers } from '../src/server/modules/restart.ts'
import type { BoardEvent } from '../src/shared/types.ts'
import { freePort } from './helpers/ports.ts'

// A module that records every start, answers `read`, subscribes on request and, depending on marker files in its
// directory, ignores SIGTERM, subscribes by itself, waits for `hold` to disappear before it subscribes, exits with
// code 1 right after it started, or exits with code 1 once its subscription is acknowledged.
const FIXTURE = `
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync } from 'node:fs'
appendFileSync('starts', process.pid + '\\n')
if (existsSync('exit-at-start')) process.exit(1)
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
if (existsSync('ignore-sigterm')) process.on('SIGTERM', () => {})
let subscribed = false
let lastEvent = null
let ack = null
const fences = new Map()
let nextFence = 1
function fence(method, params, done) {
  const id = 'fence-' + nextFence++
  fences.set(id, done)
  send({ id, method, params })
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === '$/moduleEventSubscription') {
    ack = message.params
    subscribed = message.params.types.length > 0
    if (subscribed && existsSync('crash-when-subscribed')) process.exit(1)
  }
  else if (message.method === '$/moduleEvent') lastEvent = message.params
  else if (typeof message.id === 'string' && fences.has(message.id)) { const done = fences.get(message.id); fences.delete(message.id); done(message) }
  else if (message.method === 'action/read') send({ id: message.id, result: { pid: process.pid, subscribed, lastEvent } })
  else if (message.method === 'action/subscribe') {
    ack = null
    send({ method: '$/subscribeEvents', params: { types: message.params.types } })
    // boardd handles our lines in order, so its answer to this request comes after any acknowledgement.
    fence('fence/check', {}, reply => send({ id: message.id, result: { ack, fenceError: reply.error?.message ?? null } }))
  } else if (message.method === 'action/state') {
    fence('module.state@1/get', { input: { key: 'k' } }, reply => send({ id: message.id, result: { error: reply.error?.message ?? null } }))
  }
})
setInterval(() => {}, 1 << 30)
function subscribeWhenFree() {
  if (existsSync('hold')) setTimeout(subscribeWhenFree, 20)
  else send({ method: '$/subscribeEvents', params: { types: ['changed'] } })
}
if (existsSync('auto-subscribe')) subscribeWhenFree()
`

let directory: string
const cleanups: Array<() => Promise<void> | void> = []
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-lifecycle-')) })
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  rmSync(directory, { recursive: true, force: true })
})

function writeModule(root: string, id: string, markers: string[] = [], options: { contracts?: string[], entry?: string } = {}): string {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), FIXTURE)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id, name: id, category: 'misc', version: '1.0.0',
    entry: options.entry ?? 'node index.mjs',
    contracts: options.contracts ?? ['module.events@1'],
    ui: { title: id, actions: ['read', 'subscribe', 'state'].map(action => ({ id: action, label: action })) },
  }))
  for (const marker of markers) writeFileSync(join(dir, marker), '')
  return dir
}

function starts(dir: string): number[] {
  const file = join(dir, 'starts')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

interface ManualTimer { fn: () => void, ms: number, cleared: boolean }
function manualClock() {
  let now = 0
  const scheduled: ManualTimer[] = []
  const timers: RestartTimers = {
    now: () => now,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; scheduled.push(timer); return timer },
    clearTimer: handle => { (handle as ManualTimer).cleared = true },
  }
  return { scheduled, timers, advance: (ms: number) => { now += ms } }
}

function newManager(modulesRoot: string, restart?: RestartOptions, onExternalEvent?: (event: BoardEvent) => void): { manager: ModuleManager, db: DatabaseSync } {
  const db = openDatabase(join(directory, `boards-${cleanups.length}.sqlite`))
  const manager = new ModuleManager(modulesRoot, db, new Registry(), { managedRoot: join(directory, 'state', 'modules'), restart, onExternalEvent })
  cleanups.push(async () => { await manager.stopAll(); db.close() })
  return { manager, db }
}

type ReadResult = { pid: number, subscribed: boolean, lastEvent: { event: { type: string, board: string } } | null }
const read = (manager: ModuleManager, id: string) => manager.runAction(id, 'read') as Promise<ReadResult>

async function waitSubscribed(manager: ModuleManager, id: string): Promise<void> {
  await expect.poll(async () => (await read(manager, id)).subscribed, { timeout: 5000 }).toBe(true)
}

async function killAndWaitForRestart(manager: ModuleManager, id: string, scheduled: ManualTimer[]): Promise<{ pid: number, timer: ManualTimer }> {
  const pid = manager.get(id)!.pid!
  const before = scheduled.length
  process.kill(pid, 'SIGKILL')
  await expect.poll(() => scheduled.length, { timeout: 5000 }).toBe(before + 1)
  return { pid, timer: scheduled[before]! }
}

describe('RestartScheduler', () => {
  it('doubles the delay up to the maximum and starts again from the first delay after a stable run', () => {
    const clock = manualClock()
    const restarted: string[] = []
    const scheduler = new RestartScheduler(id => restarted.push(id), { timers: clock.timers })
    scheduler.started('m')
    scheduler.exited('m')
    expect(clock.scheduled).toEqual([])
    scheduler.watch('m')
    const delays: number[] = []
    for (let i = 0; i < 9; i++) {
      scheduler.exited('m')
      const timer = clock.scheduled.at(-1)!
      delays.push(timer.ms)
      timer.fn()
      scheduler.started('m')
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000])
    expect(restarted).toHaveLength(9)
    clock.advance(60_000)
    scheduler.exited('m')
    expect(clock.scheduled.at(-1)!.ms).toBe(1000)
  })

  it('drops a pending restart when the process starts otherwise, on cancel and on close', () => {
    const clock = manualClock()
    const restarted: string[] = []
    const scheduler = new RestartScheduler(id => restarted.push(id), { timers: clock.timers })
    scheduler.watch('a')
    scheduler.watch('b')
    scheduler.watch('c')
    scheduler.exited('a')
    scheduler.started('a')
    scheduler.exited('b')
    scheduler.cancel('b')
    scheduler.exited('c')
    scheduler.watch('e')
    scheduler.exited('e')
    scheduler.unwatch('e')
    scheduler.exited('e')
    scheduler.close()
    scheduler.watch('d')
    scheduler.exited('d')
    expect(clock.scheduled.map(timer => timer.cleared)).toEqual([true, true, true, true])
    for (const timer of clock.scheduled) timer.fn()
    expect(restarted).toEqual([])
  })
})

describe('module restarts', () => {
  it('restarts a killed subscriber with growing delays, also when it dies before it subscribed again', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'subscriber', ['auto-subscribe'])
    const clock = manualClock()
    const { manager } = newManager(root, { timers: clock.timers })
    await waitSubscribed(manager, 'subscriber')

    writeFileSync(join(dir, 'hold'), '')
    const first = await killAndWaitForRestart(manager, 'subscriber', clock.scheduled)
    expect(first.timer.ms).toBe(1000)
    first.timer.fn()
    const secondPid = manager.get('subscriber')!.pid!
    expect(secondPid).not.toBe(first.pid)
    expect(manager.get('subscriber')!.running).toBe(true)

    // Killed again before it could subscribe: the restart is still wanted, and it waits longer.
    const second = await killAndWaitForRestart(manager, 'subscriber', clock.scheduled)
    expect(second.pid).toBe(secondPid)
    expect(second.timer.ms).toBe(2000)
    second.timer.fn()
    const thirdPid = manager.get('subscriber')!.pid!
    expect(thirdPid).not.toBe(secondPid)

    rmSync(join(dir, 'hold'))
    await waitSubscribed(manager, 'subscriber')
    expect((await read(manager, 'subscriber')).pid).toBe(thirdPid)
    manager.publishEvent({ type: 'changed', board: 'after-restart' })
    expect((await read(manager, 'subscriber')).lastEvent).toMatchObject({ event: { type: 'changed', board: 'after-restart' } })

    // A process that stayed up for a minute counts as healthy again.
    clock.advance(60_000)
    const third = await killAndWaitForRestart(manager, 'subscriber', clock.scheduled)
    expect(third.timer.ms).toBe(1000)
    // The second process may have died before it could record its start.
    expect(starts(dir)).toEqual(expect.arrayContaining([first.pid, thirdPid]))
  }, 20_000)

  it('does not restart a subscriber that was disabled, uninstalled or stopped while it waited', async () => {
    const root = join(directory, 'hub')
    const dirs = {
      disabled: writeModule(root, 'disabled', ['auto-subscribe']),
      uninstalled: writeModule(root, 'uninstalled', ['auto-subscribe']),
      stopped: writeModule(root, 'stopped', ['auto-subscribe']),
    }
    const clock = manualClock()
    const { manager } = newManager(root, { timers: clock.timers })
    for (const id of Object.keys(dirs)) await waitSubscribed(manager, id)

    const disabled = await killAndWaitForRestart(manager, 'disabled', clock.scheduled)
    manager.toggle('disabled', false)
    const uninstalled = await killAndWaitForRestart(manager, 'uninstalled', clock.scheduled)
    manager.uninstall('uninstalled')
    const stopped = await killAndWaitForRestart(manager, 'stopped', clock.scheduled)
    await manager.stopAll()

    for (const timer of [disabled.timer, uninstalled.timer, stopped.timer]) {
      expect(timer.cleared).toBe(true)
      timer.fn()
    }
    expect(manager.get('disabled')).toMatchObject({ enabled: false, running: false, pid: null })
    expect(manager.get('uninstalled')).toBeNull()
    expect(manager.get('stopped')!.running).toBe(false)
    for (const dir of Object.values(dirs)) expect(starts(dir)).toHaveLength(1)
  }, 20_000)

  it('makes a pending restart a no-op when a call started the module meanwhile', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'subscriber', ['auto-subscribe'])
    const clock = manualClock()
    const { manager } = newManager(root, { timers: clock.timers })
    await waitSubscribed(manager, 'subscriber')
    const { pid, timer } = await killAndWaitForRestart(manager, 'subscriber', clock.scheduled)
    const called = await read(manager, 'subscriber')
    expect(called.pid).not.toBe(pid)
    expect(timer.cleared).toBe(true)
    timer.fn()
    expect(manager.get('subscriber')!.pid).toBe(called.pid)
    expect(starts(dir)).toEqual([pid, called.pid])
  }, 20_000)

  it('stops restarting a module that ended its subscription', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'unsubscriber')
    const clock = manualClock()
    const { manager } = newManager(root, { timers: clock.timers })
    const subscribe = (types: unknown) => manager.runAction('unsubscriber', 'subscribe', { types }) as Promise<{ ack: { types: string[] } }>
    expect((await subscribe(['changed'])).ack.types).toEqual(['changed'])
    expect((await subscribe([])).ack.types).toEqual([])
    const { pid } = await read(manager, 'unsubscriber')
    process.kill(pid, 'SIGKILL')
    await expect.poll(() => manager.get('unsubscriber')!.running, { timeout: 5000 }).toBe(false)
    expect(clock.scheduled).toEqual([])
    expect(starts(dir)).toEqual([pid])
  }, 20_000)

  it('starts a module without a subscription again only on the next call', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'plain')
    const clock = manualClock()
    const { manager } = newManager(root, { timers: clock.timers })
    const { pid } = await read(manager, 'plain')
    process.kill(pid, 'SIGKILL')
    await expect.poll(() => manager.get('plain')!.running, { timeout: 5000 }).toBe(false)
    expect(clock.scheduled).toEqual([])
    expect(starts(dir)).toEqual([pid])
    const next = await read(manager, 'plain')
    expect(next.pid).not.toBe(pid)
    expect(starts(dir)).toEqual([pid, next.pid])
  }, 20_000)
})

describe('modules whose command cannot be started', () => {
  const missing = (id: string) => `无法启动模块 ${id} 的命令 ./start（ENOENT）：请检查 manifest 中的 entry 以及该命令是否存在、可执行。`
  const createStart = (dir: string) => {
    writeFileSync(join(dir, 'start'), '#!/bin/sh\nexec node index.mjs\n')
    chmodSync(join(dir, 'start'), 0o755)
  }

  it('rejects a call right after start with the reason and tries again on the next call', async () => {
    const dir = writeModule(join(directory, 'hub'), 'late', [], { entry: './start' })
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as ModuleManifest
    let exits = 0
    const provider = new ProcessProvider(manifest, dir, {}, { onExit: () => { exits++ } })
    cleanups.push(() => provider.stop())
    await expect(provider.customAction('read')).rejects.toMatchObject({ name: 'KernelError', code: 'failed', message: missing('late') })
    expect(provider.running).toBe(false)
    expect(provider.pid).toBeNull()
    expect(exits).toBe(1)
    createStart(dir)
    const result = await provider.customAction('read') as ReadResult
    expect(result.pid).toBe(provider.pid)
    expect(provider.running).toBe(true)
  }, 20_000)

  it('shows the module as failed with the reason and starts it on the next call once the command exists', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'late', [], { entry: './start' })
    const { manager } = newManager(root)
    await expect.poll(() => manager.get('late')!.status, { timeout: 5000 }).toBe('error')
    expect(manager.get('late')).toMatchObject({ enabled: true, running: false, pid: null, status: 'error', error: missing('late') })
    await expect(manager.runAction('late', 'read')).rejects.toThrow(missing('late'))
    createStart(dir)
    const result = await read(manager, 'late')
    expect(manager.get('late')).toMatchObject({ running: true, pid: result.pid, status: 'active' })
    expect(manager.get('late')).not.toHaveProperty('error')
  }, 20_000)

  it('keeps why the last process ended until one runs again, and forgets it on stop', async () => {
    const dir = writeModule(join(directory, 'hub'), 'gone', [], { entry: `${process.execPath} missing.mjs` })
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as ModuleManifest
    let exits = 0
    let recovers = 0
    const provider = new ProcessProvider(manifest, dir, {}, { onExit: () => { exits++ }, onRecover: () => { recovers++ } })
    cleanups.push(() => provider.stop())
    expect(provider.lastFailure).toBeNull()
    await expect(provider.customAction('read')).rejects.toMatchObject({ name: 'KernelError', code: 'failed' })
    await expect.poll(() => provider.lastFailure, { timeout: 5000 }).toBe('模块 gone 的进程意外退出（退出码 1）。')
    expect({ exits, recovers }).toEqual({ exits: 1, recovers: 0 })

    writeFileSync(join(dir, 'missing.mjs'), FIXTURE)
    const { pid } = await provider.customAction('read') as ReadResult
    expect(provider.lastFailure).toBeNull()
    expect(recovers).toBe(1)

    process.kill(pid, 'SIGKILL')
    await expect.poll(() => provider.lastFailure, { timeout: 5000 }).toBe('模块 gone 的进程意外退出（信号 SIGKILL）。')
    expect({ exits, recovers }).toEqual({ exits: 2, recovers: 1 })
    await provider.stop()
    expect(provider.lastFailure).toBeNull()
  }, 20_000)

  it('keeps the reason of a command that cannot be started across calls that fail the same way', async () => {
    const dir = writeModule(join(directory, 'hub'), 'late', [], { entry: './start' })
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as ModuleManifest
    let recovers = 0
    const provider = new ProcessProvider(manifest, dir, {}, { onRecover: () => { recovers++ } })
    cleanups.push(() => provider.stop())
    await expect(provider.customAction('read')).rejects.toThrow(missing('late'))
    expect(provider.lastFailure).toBe(missing('late'))
    await expect(provider.customAction('read')).rejects.toThrow(missing('late'))
    expect(provider.lastFailure).toBe(missing('late'))
    expect(recovers).toBe(0)
  }, 20_000)
})

describe('modules that end unexpectedly', () => {
  const changed: BoardEvent = { type: 'changed', board: null }

  it('shows a module whose script is missing as failed with its exit code, and active once it runs', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'gone', [], { entry: `${process.execPath} missing.mjs` })
    const events: BoardEvent[] = []
    const { manager } = newManager(root, undefined, event => events.push(event))
    await expect.poll(() => manager.get('gone')!.status, { timeout: 5000 }).toBe('error')
    expect(manager.get('gone')).toMatchObject({ enabled: true, running: false, pid: null, error: '模块 gone 的进程意外退出（退出码 1）。' })
    expect(manager.list().find(info => info.manifest.id === 'gone')).toMatchObject({ status: 'error' })
    expect(events).toEqual([changed])

    writeFileSync(join(dir, 'missing.mjs'), FIXTURE)
    const { pid } = await read(manager, 'gone')
    expect(manager.get('gone')).toMatchObject({ running: true, pid, status: 'active' })
    expect(manager.get('gone')).not.toHaveProperty('error')
    expect(events).toEqual([changed, changed])

    manager.toggle('gone', false)
    await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false)
    expect(manager.get('gone')).toMatchObject({ status: 'disabled', running: false })
    expect(manager.get('gone')).not.toHaveProperty('error')
    expect(events).toEqual([changed, changed])
  }, 20_000)

  it('publishes changed when the current process ends or runs again, never for a stopped or replaced one', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'plain')
    const events: BoardEvent[] = []
    const { manager } = newManager(root, undefined, event => events.push(event))
    const first = await read(manager, 'plain')
    process.kill(first.pid, 'SIGKILL')
    await expect.poll(() => events.length, { timeout: 5000 }).toBe(1)
    expect(manager.get('plain')).toMatchObject({ status: 'error', pid: null, error: '模块 plain 的进程意外退出（信号 SIGKILL）。' })
    const second = await read(manager, 'plain')
    expect(events).toEqual([changed, changed])
    expect(manager.get('plain')).toMatchObject({ status: 'active', pid: second.pid })

    // The provider a reload replaced, started and killed on its own, no longer speaks for the module.
    const replaced = manager.getProvider('plain')!
    manager.reload('plain')
    const current = await read(manager, 'plain')
    replaced.start()
    cleanups.push(() => replaced.stop())
    const replacedPid = replaced.pid!
    await expect.poll(() => starts(dir).includes(replacedPid), { timeout: 5000 }).toBe(true)
    process.kill(replacedPid, 'SIGKILL')
    await expect.poll(() => replaced.lastFailure, { timeout: 5000 }).toBe('模块 plain 的进程意外退出（信号 SIGKILL）。')
    expect(manager.get('plain')).toMatchObject({ status: 'active', pid: current.pid })

    manager.toggle('plain', false)
    await expect.poll(() => alive(current.pid), { timeout: 5000 }).toBe(false)
    expect(events).toEqual([changed, changed])
  }, 20_000)

  it('backs off a subscriber that crashes on every start, though each end publishes changed', async () => {
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'crasher', ['auto-subscribe', 'crash-when-subscribed'])
    const clock = manualClock()
    const events: BoardEvent[] = []
    let managerRef: ModuleManager | null = null
    // Like the page, answer every event by reading the module list.
    const { manager } = newManager(root, { timers: clock.timers }, event => { events.push(event); managerRef?.list() })
    managerRef = manager
    await expect.poll(() => clock.scheduled.length, { timeout: 5000 }).toBe(1)
    for (let index = 0; index < 4; index++) {
      clock.scheduled[index]!.fn()
      await expect.poll(() => clock.scheduled.length, { timeout: 5000 }).toBe(index + 2)
    }
    expect(clock.scheduled.map(timer => timer.ms)).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(starts(dir)).toHaveLength(5)
    expect(events).toHaveLength(1 + 4 * 2)
    expect(events.every(event => event.type === 'changed' && event.board === null)).toBe(true)
    expect(manager.get('crasher')).toMatchObject({ status: 'error', error: '模块 crasher 的进程意外退出（退出码 1）。' })
  }, 20_000)

  it('starts no module from the read routes the page calls after changed', async () => {
    const { startBoardd } = await import('../src/server/main.ts')
    const root = join(directory, 'hub')
    const dir = writeModule(root, 'crasher', ['exit-at-start'])
    const stateDir = join(directory, 'boardd')
    mkdirSync(stateDir)
    const port = await freePort()
    const boardd = await startBoardd({ stateDir, port, uiDir: null, modulesDir: root, updateDriver: null })
    cleanups.push(() => boardd.close())
    const events: BoardEvent[] = []
    boardd.service.events.on('event', (event: BoardEvent) => events.push(event))
    const manager = boardd.service.modulesManager
    await expect.poll(() => manager.get('crasher')!.status, { timeout: 5000 }).toBe('error')
    expect(starts(dir)).toHaveLength(1)
    const before = events.length
    const routes = ['/api/state', '/api/modules', '/api/module?id=crasher', '/api/modules/config?id=crasher', '/api/history',
      '/api/runs', '/api/targets', '/api/modules/sources', '/api/settings/module-sync']
    for (const route of routes) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`)
      expect(response.status, route).toBe(200)
      expect(manager.get('crasher'), route).toMatchObject({ status: 'error', running: false, pid: null })
    }
    const modules = await (await fetch(`http://127.0.0.1:${port}/api/modules`)).json() as { modules: Array<{ manifest: { id: string }, status: string, error?: string }> }
    expect(modules.modules.find(info => info.manifest.id === 'crasher')).toMatchObject({ status: 'error', error: '模块 crasher 的进程意外退出（退出码 1）。' })
    expect(events).toHaveLength(before)
    expect(starts(dir)).toHaveLength(1)

    // An action is a call, so it starts the module again: it runs (changed) and ends (changed).
    await expect(boardd.service.runModuleAction('user:troy', 'crasher', 'read')).rejects.toThrow()
    await expect.poll(() => starts(dir).length, { timeout: 5000 }).toBe(2)
    await expect.poll(() => events.filter(event => event.type === 'changed' && event.board === null).length, { timeout: 5000 }).toBeGreaterThanOrEqual(before + 2)
    await expect.poll(() => manager.get('crasher')!.status, { timeout: 5000 }).toBe('error')
  }, 20_000)
})

describe('event subscription requests', () => {
  it('subscribes to the known types and acknowledges exactly those', async () => {
    const root = join(directory, 'hub')
    writeModule(root, 'subscriber', [], { contracts: ['module.events@1', 'module.state@1'] })
    const { manager } = newManager(root)
    const subscribe = (types: unknown) => manager.runAction('subscriber', 'subscribe', { types }) as Promise<{ ack: unknown, fenceError: string | null }>

    const partial = await subscribe(['changed', 'future-type', 'changed'])
    expect(partial.ack).toEqual({ contract: 'module.events@1', types: ['changed'] })
    expect(partial.fenceError).toBe('boardd 不支持模块请求 fence/check：模块只能请求 module.state@1/get、put 和 delete。')
    manager.publishEvent({ type: 'changed', board: 'a' })
    expect((await read(manager, 'subscriber')).lastEvent).toMatchObject({ event: { type: 'changed', board: 'a' } })

    expect((await subscribe(['future-type'])).ack).toEqual({ contract: 'module.events@1', types: [] })
    manager.publishEvent({ type: 'changed', board: 'b' })
    expect((await read(manager, 'subscriber')).lastEvent).toMatchObject({ event: { board: 'a' } })

    for (const invalid of ['changed', ['changed', 1], null, {}]) {
      expect((await subscribe(invalid)).ack).toEqual({ contract: 'module.events@1', types: [] })
    }
    manager.publishEvent({ type: 'changed', board: 'c' })
    expect((await read(manager, 'subscriber')).lastEvent).toMatchObject({ event: { board: 'a' } })
  }, 20_000)

  it('tells a module in Chinese that it may not use module state', async () => {
    const root = join(directory, 'hub')
    writeModule(root, 'stateless')
    const { manager } = newManager(root)
    expect(await manager.runAction('stateless', 'state')).toEqual({
      error: '模块 stateless 无权使用 module.state@1：请确认模块已启用，并在 manifest 的 contracts 中声明 module.state@1。',
    })
  }, 20_000)
})

describe('stopping modules', () => {
  it('stopAll resolves only after a module that ignores SIGTERM is gone, stopping modules in parallel', async () => {
    const root = join(directory, 'hub')
    writeModule(root, 'stubborn-a', ['ignore-sigterm'])
    writeModule(root, 'stubborn-b', ['ignore-sigterm'])
    const { manager } = newManager(root)
    const pids = [(await read(manager, 'stubborn-a')).pid, (await read(manager, 'stubborn-b')).pid]
    const started = Date.now()
    await manager.stopAll()
    const elapsed = Date.now() - started
    expect(pids.map(alive)).toEqual([false, false])
    expect(elapsed).toBeGreaterThanOrEqual(1900)
    expect(elapsed).toBeLessThan(3500)
  }, 20_000)

  it('stopAll resolves quickly for a normal module and for one that never started', async () => {
    const root = join(directory, 'hub')
    writeModule(root, 'normal')
    writeModule(root, 'missing', [], { entry: 'boardlab-missing-entry-for-test' })
    const { manager } = newManager(root)
    const { pid } = await read(manager, 'normal')
    const started = Date.now()
    await manager.stopAll()
    expect(alive(pid)).toBe(false)
    expect(Date.now() - started).toBeLessThan(1500)
  }, 20_000)

  it('stopAll works under fake timers', async () => {
    const root = join(directory, 'hub')
    writeModule(root, 'normal')
    writeModule(root, 'missing', [], { entry: 'boardlab-missing-entry-for-test' })
    const { manager } = newManager(root)
    const { pid } = await read(manager, 'normal')
    vi.useFakeTimers()
    try {
      await manager.stopAll()
    } finally {
      vi.useRealTimers()
    }
    expect(alive(pid)).toBe(false)
  }, 20_000)

  it('closing boardd leaves no module process behind', async () => {
    const { startBoardd } = await import('../src/server/main.ts')
    const root = join(directory, 'hub')
    writeModule(root, 'stubborn', ['ignore-sigterm'])
    writeModule(root, 'subscriber', ['auto-subscribe'])
    const stateDir = join(directory, 'boardd')
    mkdirSync(stateDir)
    const boardd = await startBoardd({ stateDir, port: await freePort(), uiDir: null, modulesDir: root, updateDriver: null })
    let closed = false
    cleanups.push(async () => { if (!closed) await boardd.close() })
    const manager = boardd.service.modulesManager
    const pids = [(await read(manager, 'stubborn')).pid]
    await waitSubscribed(manager, 'subscriber')
    pids.push(manager.get('subscriber')!.pid!)
    const started = Date.now()
    await boardd.close()
    closed = true
    expect(pids.map(alive)).toEqual([false, false])
    expect(Date.now() - started).toBeLessThan(3500)
  }, 20_000)
})
