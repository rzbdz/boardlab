import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import type { BoardEvent } from '../src/shared/types.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-events-')) })
afterEach(() => rmSync(directory, { recursive: true, force: true }))

async function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 3000
  let value = await read()
  while (!ready(value) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
    value = await read()
  }
  if (!ready(value)) throw new Error('module event subscription did not become ready')
  return value
}

describe('module event subscriptions', () => {
  it('filters core events by subscription and bounds best-effort IPC delivery', async () => {
    const db = openDatabase(join(directory, 'events.sqlite'))
    const modules = join(directory, 'modules')
    const moduleDir = join(modules, 'misc', 'event-fixture')
    mkdirSync(moduleDir, { recursive: true })
    const source = `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let subscribed = false
let lastEvent = null
input.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === '$/moduleEventSubscription') subscribed = true
  else if (message.method === '$/moduleEvent') lastEvent = message.params
  else if (message.method === 'action/read') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { subscribed, lastEvent } }) + '\\n')
})
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '$/subscribeEvents', params: { types: ['changed'] } }) + '\\n')
`
    writeFileSync(join(moduleDir, 'index.mjs'), source)
    const manifest: ModuleManifest = { id: 'event-fixture', name: 'Event fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.events@1'] }
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
    const unprivilegedDir = join(modules, 'misc', 'unprivileged-fixture')
    mkdirSync(unprivilegedDir, { recursive: true })
    writeFileSync(join(unprivilegedDir, 'index.mjs'), source)
    writeFileSync(join(unprivilegedDir, 'manifest.json'), JSON.stringify({ ...manifest, id: 'unprivileged-fixture', contracts: [] }))
    const manager = new ModuleManager(modules, db, new Registry())
    try {
      await waitFor(() => manager.runAction('event-fixture', 'read') as Promise<{ subscribed: boolean }>, value => value.subscribed)
      expect(await manager.runAction('unprivileged-fixture', 'read')).toEqual({ subscribed: false, lastEvent: null })
      manager.publishEvent({ type: 'lease-granted', board: 'board-a', holder: 'codex:test' })
      expect(await manager.runAction('event-fixture', 'read')).toMatchObject({ subscribed: true, lastEvent: null })
      expect(await manager.runAction('unprivileged-fixture', 'read')).toEqual({ subscribed: false, lastEvent: null })
      manager.publishEvent({ type: 'changed', board: 'board-a' })
      expect(await manager.runAction('event-fixture', 'read')).toMatchObject({
        subscribed: true,
        lastEvent: {
          contract: 'module.events@1',
          id: expect.any(String),
          at: expect.any(String),
          event: { type: 'changed', board: 'board-a' },
        },
      })
      const oversized: BoardEvent = { type: 'scan', scan: { id: 'large', holder: 'fixture', scope: [], status: 'done', startedAt: '', finishedAt: '', message: 'x'.repeat(70_000), steps: [], result: [] } }
      manager.publishEvent(oversized)
      expect(await manager.runAction('event-fixture', 'read')).toMatchObject({ lastEvent: { event: { type: 'changed', board: 'board-a' } } })
      manager.toggle('event-fixture', false)
      manager.toggle('event-fixture', true)
      await waitFor(() => manager.runAction('event-fixture', 'read') as Promise<{ subscribed: boolean }>, value => value.subscribed)
      manager.publishEvent({ type: 'changed', board: 'board-b' })
      expect(await manager.runAction('event-fixture', 'read')).toMatchObject({ lastEvent: { event: { type: 'changed', board: 'board-b' } } })
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
