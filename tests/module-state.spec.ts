import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { ModuleStateStore, MODULE_STATE_LIMITS } from '../src/server/modules/state-store.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-state-')) })
afterEach(() => rmSync(directory, { recursive: true, force: true }))

describe('module state store', () => {
  it('isolates records by module and preserves values across database reopen', () => {
    const file = join(directory, 'state.sqlite')
    let db = openDatabase(file)
    let store = new ModuleStateStore(db)
    store.put('alerts', 'rules/one', { enabled: true })
    store.put('feedback', 'rules/one', { enabled: false })
    expect(store.get('alerts', 'rules/one')).toEqual({ value: { enabled: true }, present: true, secret: false })
    db.close()
    db = openDatabase(file)
    store = new ModuleStateStore(db)
    expect(store.get('alerts', 'rules/one').value).toEqual({ enabled: true })
    expect(store.get('feedback', 'rules/one').value).toEqual({ enabled: false })
    db.close()
  })

  it('atomically replaces and deletes records while enforcing record and module quotas', () => {
    const db = openDatabase(join(directory, 'quota.sqlite'))
    const store = new ModuleStateStore(db)
    store.put('quota', 'same', 'first')
    store.put('quota', 'same', 'second')
    expect(store.get('quota', 'same').value).toBe('second')
    expect(() => store.put('quota', 'large', 'x'.repeat(MODULE_STATE_LIMITS.maxRecordBytes + 1))).toThrow(/record quota/)
    for (let index = 1; index < MODULE_STATE_LIMITS.maxRecords; index++) store.put('quota', `key-${index}`, index)
    expect(() => store.put('quota', 'overflow', true)).toThrow(/record quota exceeded/)
    expect(store.delete('quota', 'same')).toBe(true)
    expect(store.delete('quota', 'same')).toBe(false)
    for (let index = 0; index < 8; index++) store.put('bytes', `chunk-${index}`, 'x'.repeat(60_000))
    expect(() => store.put('bytes', 'overflow', 'x'.repeat(60_000))).toThrow(/module quota exceeded/)
    db.close()
  })

  it('keeps secret records write-only and clears them when a module is uninstalled', () => {
    const db = openDatabase(join(directory, 'secret.sqlite'))
    const modules = join(directory, 'modules')
    const moduleDir = join(modules, 'misc', 'state-fixture')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), 'setInterval(() => {}, 1000)\n')
    const manifest: ModuleManifest = { id: 'state-fixture', name: 'State fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.state@1'] }
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
    const manager = new ModuleManager(modules, db, new Registry(), { managedRoot: join(directory, 'managed') })
    manager.state.put('state-fixture', 'credential', { token: 'hidden-value' }, true)
    expect(manager.state.get('state-fixture', 'credential')).toEqual({ value: null, present: true, secret: true })
    manager.uninstall('state-fixture')
    expect(manager.state.get('state-fixture', 'credential')).toEqual({ value: null, present: false, secret: false })
    manager.stopAll()
    db.close()
  })

  it('serves state contract requests from a module process over the manager IPC channel', async () => {
    const db = openDatabase(join(directory, 'ipc.sqlite'))
    const modules = join(directory, 'ipc-modules')
    const moduleDir = join(modules, 'misc', 'state-ipc')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let actionId
input.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'action/roundtrip') {
    actionId = message.id
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'module.state@1/put', params: { input: { key: 'secret', value: 'hidden-value', secret: true } } }) + '\\n')
  } else if (message.id === 100) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'module.state@1/get', params: { input: { key: 'secret' } } }) + '\\n')
  } else if (message.id === 101) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: actionId, result: message.result }) + '\\n')
  }
})
`)
    const manifest: ModuleManifest = { id: 'state-ipc', name: 'State IPC fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.state@1'] }
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
    const manager = new ModuleManager(modules, db, new Registry())
    try {
      await expect(manager.runAction('state-ipc', 'roundtrip')).resolves.toEqual({ value: null, present: true, secret: true })
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
