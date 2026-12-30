import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { moduleEventEnvelope } from '../src/server/modules/events.ts'
import type { RestartTimers } from '../src/server/modules/restart.ts'
import type { BoardEvent } from '../src/shared/types.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

/**
 * Subscribes on its first start to the types in `types.json` (later starts do not subscribe again), records what it
 * receives, and reports it on `action/read` (boards cut to 16 characters). `action/hold` stops reading stdin until SIGUSR2.
 */
const EVENT_MODULE = `
import { createInterface } from 'node:readline'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const lines = createInterface({ input: process.stdin })
let ack = null
const events = []
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === '$/moduleEventSubscription') ack = message.params
  else if (message.method === '$/moduleEvent') events.push(message.params)
  else if (message.method === 'action/read') {
    const boards = events.map(e => typeof e.event.board === 'string' ? e.event.board.slice(0, 16) : null)
    send({ id: message.id, result: { pid: process.pid, ack, count: events.length, boards, last: events.at(-1) ?? null } })
  } else if (message.method === 'action/hold') {
    send({ id: message.id, result: { ok: true } })
    lines.pause()
  }
})
// A paused stdin no longer keeps the process alive.
setInterval(() => {}, 1 << 30)
process.on('SIGUSR2', () => lines.resume())
if (!existsSync('subscribed-once')) {
  writeFileSync('subscribed-once', '')
  send({ method: '$/subscribeEvents', params: { types: JSON.parse(readFileSync('types.json', 'utf8')) } })
}
`

interface ReadResult {
  pid: number
  ack: { contract: string, types: string[] } | null
  count: number
  boards: Array<string | null>
  last: { contract: string, id: string, at: string, event: BoardEvent } | null
}

let directory: string
const cleanups: Array<() => Promise<void> | void> = []
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-events-')) })
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  rmSync(directory, { recursive: true, force: true })
})

// Restarts never fire on their own, so only the test's calls start a module process again.
const idleTimers: RestartTimers = { now: () => 0, setTimer: () => null, clearTimer: () => {} }

function writeModule(id: string, types: string[], contracts = ['module.events@1']): string {
  const dir = join(directory, 'modules', 'misc', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), EVENT_MODULE)
  writeFileSync(join(dir, 'types.json'), JSON.stringify(types))
  const manifest: ModuleManifest = {
    id, name: id, category: 'misc', version: '1.0.0', entry: `${process.execPath} index.mjs`, contracts,
    ui: { title: id, actions: [{ id: 'read', label: 'read' }, { id: 'hold', label: 'hold' }] },
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}

function newManager(): ModuleManager {
  const db = openDatabase(join(directory, 'events.sqlite'))
  const manager = new ModuleManager(join(directory, 'modules'), db, new Registry(), { restart: { timers: idleTimers } })
  cleanups.push(async () => { await manager.stopAll(); db.close() })
  return manager
}

const read = (manager: ModuleManager, id: string) => manager.runAction(id, 'read') as Promise<ReadResult>

async function waitSubscribed(manager: ModuleManager, id: string): Promise<void> {
  await expect.poll(async () => (await read(manager, id)).ack !== null, { timeout: 5000 }).toBe(true)
}

/** The bytes boardd writes for this event: the envelope's id and timestamp have a fixed length. */
function lineBytes(event: BoardEvent): number {
  return Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', method: '$/moduleEvent', params: moduleEventEnvelope(event) }) + '\n')
}

/** A `changed` event whose line is exactly `bytes` long. */
function changedOfSize(bytes: number, fill = 'x'): BoardEvent {
  const base = lineBytes({ type: 'changed', board: '' })
  return { type: 'changed', board: fill.repeat(bytes - base) }
}

describe('module event subscriptions', () => {
  it('delivers only the subscribed types, and only to a module that declares module.events@1', async () => {
    writeModule('subscriber', ['changed'])
    writeModule('unprivileged', ['changed'], [])
    const manager = newManager()
    await waitSubscribed(manager, 'subscriber')
    expect((await read(manager, 'subscriber')).ack).toEqual({ contract: 'module.events@1', types: ['changed'] })

    manager.publishEvent({ type: 'lease-granted', board: 'board-a', holder: 'codex:test' })
    manager.publishEvent({ type: 'changed', board: 'board-a' })
    expect(await read(manager, 'subscriber')).toMatchObject({
      count: 1,
      last: { contract: 'module.events@1', id: expect.any(String), at: expect.any(String), event: { type: 'changed', board: 'board-a' } },
    })
    expect(await read(manager, 'unprivileged')).toMatchObject({ ack: null, count: 0 })
  }, 20_000)

  it('drops an event above 64 KiB and events beyond the write backlog, and delivers again once it drains', async () => {
    writeModule('subscriber', ['changed', 'scan'])
    const manager = newManager()
    await waitSubscribed(manager, 'subscriber')

    manager.publishEvent(changedOfSize(64 * 1024, 'a'))
    manager.publishEvent(changedOfSize(64 * 1024 + 1, 'b'))
    const scan: BoardEvent = { type: 'scan', scan: { id: 'large', holder: 'fixture', scope: [], status: 'done', startedAt: '', finishedAt: '', message: 'x'.repeat(70_000), steps: [], result: [] } }
    manager.publishEvent(scan)
    manager.publishEvent({ type: 'changed', board: 'after' })
    const sized = await read(manager, 'subscriber')
    expect(sized.boards).toEqual(['a'.repeat(16), 'after'])

    // While the module does not read, boardd queues at most 256 KiB for it and drops the rest.
    await manager.runAction('subscriber', 'hold')
    const published = 64
    for (let index = 0; index < published; index++) manager.publishEvent(changedOfSize(60 * 1024))
    process.kill(manager.get('subscriber')!.pid!, 'SIGUSR2')
    const backlog = await read(manager, 'subscriber')
    expect(backlog.count - sized.count).toBeGreaterThan(0)
    expect(backlog.count - sized.count).toBeLessThan(published)

    manager.publishEvent({ type: 'changed', board: 'drained' })
    expect((await read(manager, 'subscriber')).boards.at(-1)).toBe('drained')
  }, 20_000)

  it('forgets the subscription when the module process exits', async () => {
    writeModule('subscriber', ['changed'])
    const manager = newManager()
    await waitSubscribed(manager, 'subscriber')
    const { pid } = await read(manager, 'subscriber')

    process.kill(pid, 'SIGKILL')
    await expect.poll(() => manager.get('subscriber')!.running, { timeout: 5000 }).toBe(false)
    expect((await read(manager, 'subscriber')).pid).not.toBe(pid)
    manager.publishEvent({ type: 'changed', board: 'after-exit' })
    expect(await read(manager, 'subscriber')).toMatchObject({ ack: null, count: 0 })
  }, 20_000)
})
