import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { ModuleStateStore } from '../src/server/modules/state-store.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

const SECRET = 'tok-7f3a91c2-secret-marker'
const KEY_ERROR = '模块状态的键无效：键以字母或数字开头，只能包含字母、数字和 _ . : / -，最长 128 个字符。'
const RECORD_BYTES_ERROR = '模块状态的单条记录超过 64 KiB 的上限：请把值拆成更小的记录。'
const RECORD_COUNT_ERROR = '模块状态的记录数超过 64 条的上限：请先删除不用的记录。'
const MODULE_BYTES_ERROR = '模块状态的总大小超过 512 KiB 的上限：请先删除不用的记录或缩小记录。'
const JSON_ERROR = '模块状态的值无法转换成 JSON：请只保存 JSON 能表示的值。'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-state-')) })
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function thrown(run: () => unknown): Error {
  try { run() } catch (error) { return error as Error }
  throw new Error('expected an error')
}

/**
 * A module process that talks `module.state@1` to boardd: each UI action sends one state request and answers with
 * its result, or fails with the error message boardd returned.
 */
const STATE_MODULE = `
import { createInterface } from 'node:readline'
const SECRET = ${JSON.stringify(SECRET)}
const waiting = new Map()
let next = 1000
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const call = (method, input) => new Promise((resolve, reject) => {
  const id = next++
  waiting.set(id, { resolve, reject })
  send({ id, method: 'module.state@1/' + method, params: { input } })
})
const actions = {
  request: params => call(params.method, params.input),
  store: () => call('put', { key: 'credential', value: { token: SECRET }, secret: true }),
  read: () => call('get', { key: 'credential' }),
  forget: () => call('delete', { key: 'credential' }),
  oversize: () => call('put', { key: 'credential', value: { token: SECRET, padding: 'x'.repeat(64 * 1024) }, secret: true }),
  badKey: () => call('put', { key: '../' + SECRET, value: SECRET, secret: true }),
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === undefined && waiting.has(message.id)) {
    const pending = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error) pending.reject(new Error(message.error.message))
    else pending.resolve(message.result)
  } else if (typeof message.method === 'string' && message.method.startsWith('action/') && message.id !== undefined) {
    Promise.resolve()
      .then(() => actions[message.method.slice('action/'.length)](message.params))
      .then(result => send({ id: message.id, result }), error => send({ id: message.id, error: { code: -32000, message: error.message } }))
  }
})
`

function writeStateModule(modulesRoot: string, id: string): void {
  const moduleDir = join(modulesRoot, 'misc', id)
  mkdirSync(moduleDir, { recursive: true })
  writeFileSync(join(moduleDir, 'index.mjs'), STATE_MODULE)
  const actions = ['request', 'store', 'read', 'forget', 'oversize', 'badKey'].map(action => ({ id: action, label: action }))
  const manifest: ModuleManifest = { id, name: `State fixture ${id}`, category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.state@1'], ui: { title: id, actions } }
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
}

describe('module state store', () => {
  it('isolates records by module and preserves values across database reopen', () => {
    const file = join(directory, 'state.sqlite')
    let db = openDatabase(file)
    let store = new ModuleStateStore(db)
    store.put('alerts', 'rules/one', { enabled: true })
    store.put('feedback', 'rules/one', { enabled: false })
    store.put('alerts', 'credential', { token: SECRET }, true)
    expect(store.get('alerts', 'rules/one')).toEqual({ value: { enabled: true }, present: true, secret: false })
    expect(store.get('feedback', 'credential')).toEqual({ value: null, present: false, secret: false })
    db.close()
    db = openDatabase(file)
    store = new ModuleStateStore(db)
    expect(store.get('alerts', 'rules/one').value).toEqual({ enabled: true })
    expect(store.get('feedback', 'rules/one').value).toEqual({ enabled: false })
    expect(store.get('alerts', 'credential')).toEqual({ value: { token: SECRET }, present: true, secret: true })
    store.put('alerts', 'credential', 'public')
    expect(store.get('alerts', 'credential')).toEqual({ value: 'public', present: true, secret: false })
    db.close()
  })

  it('allows exactly 64 records, 64 KiB per record and 512 KiB per module, and keeps the old record when a put fails', () => {
    const db = openDatabase(join(directory, 'quota.sqlite'))
    const store = new ModuleStateStore(db)
    // A string value takes its length plus two quotes as JSON text.
    const ofBytes = (bytes: number) => 'x'.repeat(bytes - 2)
    store.put('quota', 'same', 'first')
    store.put('quota', 'same', 'second')
    expect(store.get('quota', 'same').value).toBe('second')
    for (let index = 1; index < 64; index++) store.put('quota', `key-${index}`, index)
    expect(thrown(() => store.put('quota', 'overflow', SECRET, true)).message).toBe(RECORD_COUNT_ERROR)
    expect(store.get('quota', 'overflow').present).toBe(false)
    store.put('quota', 'key-63', 'replaced at the limit')
    expect(store.delete('quota', 'same')).toBe(true)
    expect(store.delete('quota', 'same')).toBe(false)
    store.put('quota', 'overflow', 'fits again')

    store.put('record', 'largest', ofBytes(64 * 1024))
    expect(thrown(() => store.put('record', 'largest', ofBytes(64 * 1024 + 1))).message).toBe(RECORD_BYTES_ERROR)
    expect(store.get('record', 'largest').value).toBe(ofBytes(64 * 1024))

    for (let index = 0; index < 7; index++) store.put('bytes', `chunk-${index}`, ofBytes(64 * 1024))
    store.put('bytes', 'chunk-7', ofBytes(64 * 1024 - 1))
    store.put('bytes', 'tiny', 1)
    expect(thrown(() => store.put('bytes', 'tiny', 10)).message).toBe(MODULE_BYTES_ERROR)
    expect(store.get('bytes', 'tiny').value).toBe(1)
    expect(thrown(() => store.put('bytes', 'overflow', SECRET, true)).message).toBe(MODULE_BYTES_ERROR)
    expect(store.get('bytes', 'overflow').present).toBe(false)
    db.close()
  })

  it('rejects invalid keys and values in Chinese without echoing the key or the value', () => {
    const db = openDatabase(join(directory, 'errors.sqlite'))
    const store = new ModuleStateStore(db)
    const errors = [
      thrown(() => store.put('errors', `../${SECRET}`, SECRET, true)),
      thrown(() => store.get('errors', '')),
      thrown(() => store.delete('errors', 'x'.repeat(129))),
      thrown(() => store.put('errors', 'large', SECRET + 'x'.repeat(64 * 1024), true)),
      thrown(() => store.put('errors', 'bigint', { token: SECRET, size: 1n }, true)),
    ]
    expect(errors.map(error => error.message)).toEqual([KEY_ERROR, KEY_ERROR, KEY_ERROR, RECORD_BYTES_ERROR, JSON_ERROR])
    for (const error of errors) expect(error.message).not.toContain(SECRET)
    db.close()
  })

  it('returns secret records to their module and clears them when the module is uninstalled', () => {
    const db = openDatabase(join(directory, 'secret.sqlite'))
    const modules = join(directory, 'modules')
    writeStateModule(modules, 'state-fixture')
    const manager = new ModuleManager(modules, db, new Registry(), { managedRoot: join(directory, 'managed') })
    try {
      manager.state.put('state-fixture', 'credential', { token: SECRET }, true)
      expect(manager.state.get('state-fixture', 'credential')).toEqual({ value: { token: SECRET }, present: true, secret: true })
      manager.uninstall('state-fixture')
      expect(manager.state.get('state-fixture', 'credential')).toEqual({ value: null, present: false, secret: false })
    } finally {
      manager.stopAll()
      db.close()
    }
  })

  it('round-trips a secret through a module process, across a restart, and never to another module', async () => {
    const file = join(directory, 'ipc.sqlite')
    const modules = join(directory, 'ipc-modules')
    writeStateModule(modules, 'state-ipc')
    writeStateModule(modules, 'state-other')
    let db = openDatabase(file)
    let manager = new ModuleManager(modules, db, new Registry())
    try {
      await expect(manager.runAction('state-ipc', 'store')).resolves.toEqual({ ok: true })
      await expect(manager.runAction('state-ipc', 'read')).resolves.toEqual({ value: { token: SECRET }, present: true, secret: true })
      await expect(manager.runAction('state-other', 'read')).resolves.toEqual({ value: null, present: false, secret: false })
    } finally {
      manager.stopAll()
      db.close()
    }

    db = openDatabase(file)
    manager = new ModuleManager(modules, db, new Registry())
    try {
      await expect(manager.runAction('state-ipc', 'read')).resolves.toEqual({ value: { token: SECRET }, present: true, secret: true })
      await expect(manager.runAction('state-other', 'read')).resolves.toEqual({ value: null, present: false, secret: false })
      await expect(manager.runAction('state-other', 'forget')).resolves.toEqual({ deleted: false })
      await expect(manager.runAction('state-ipc', 'read')).resolves.toMatchObject({ present: true })
      await expect(manager.runAction('state-ipc', 'oversize')).rejects.toThrow(RECORD_BYTES_ERROR)
      await expect(manager.runAction('state-ipc', 'badKey')).rejects.toThrow(KEY_ERROR)
      const request = (method: string, input: unknown) => manager.runAction('state-ipc', 'request', { method, input })
      await expect(request('put', { key: 'loose' })).rejects.toThrow('$.value 不能为空')
      await expect(request('put', { key: 'loose', value: 1, secret: 'yes' })).rejects.toThrow('$.secret 应该是 boolean')
      await expect(request('get', { key: 'loose', module: 'state-other' })).rejects.toThrow('$ 不允许有额外的字段：module')
      await expect(request('get', { key: 'loose' })).resolves.toEqual({ value: null, present: false, secret: false })
      await expect(manager.runAction('state-ipc', 'forget')).resolves.toEqual({ deleted: true })
      await expect(manager.runAction('state-ipc', 'read')).resolves.toEqual({ value: null, present: false, secret: false })
    } finally {
      manager.stopAll()
      db.close()
    }
  }, 30_000)

  it('keeps a secret out of the state, module, history and export answers of boardd', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient } = await import('../src/shared/client.ts')
    const file = join(directory, 'boardd.sqlite')
    const modules = join(directory, 'boardd-modules')
    writeStateModule(modules, 'state-http')
    const hardware = { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } }

    const start = async (name: string) => {
      const db = openDatabase(file)
      const service = new BoardService({ db, modulesDir: modules, hardware })
      const socket = join(directory, `${name}.sock`)
      const server = await serve(service, { port: 0, socketPath: socket, uiDir: null })
      const stop = async () => { await server.close(); service.modulesManager.stopAll(); db.close() }
      return { service, client: new BoardsClient(socket, 'user:troy'), stop }
    }
    const answers = async (client: InstanceType<typeof BoardsClient>) => {
      const results = await Promise.all([
        client.state(),
        client.modules(),
        client.module('state-http'),
        client.call('GET', '/api/history?limit=1000'),
        client.exportToml(),
      ])
      return results.map(result => typeof result === 'string' ? result : JSON.stringify(result))
    }

    let boardd = await start('first')
    try {
      await expect(boardd.client.runModuleAction('state-http', 'store')).resolves.toEqual({ ok: true })
      await expect(boardd.client.runModuleAction('state-http', 'oversize')).rejects.toThrow(RECORD_BYTES_ERROR)
      await expect(boardd.client.runModuleAction('state-http', 'badKey')).rejects.toThrow(KEY_ERROR)
      const history = JSON.stringify(await boardd.client.call('GET', '/api/history?limit=1000'))
      expect(history).toContain(RECORD_BYTES_ERROR)
      expect(history).toContain(KEY_ERROR)
      for (const answer of await answers(boardd.client)) expect(answer).not.toContain(SECRET)
    } finally {
      await boardd.stop()
    }

    boardd = await start('second')
    try {
      await expect(boardd.service.modulesManager.runAction('state-http', 'read')).resolves.toEqual({ value: { token: SECRET }, present: true, secret: true })
      for (const answer of await answers(boardd.client)) expect(answer).not.toContain(SECRET)
    } finally {
      await boardd.stop()
    }
  }, 30_000)
})
