import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { ModuleRequestStore } from '../src/server/modules/request-store.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'
import { BoardError, BoardService } from '../src/server/service.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'module-requests-')) })
afterEach(() => rmSync(directory, { recursive: true, force: true }))

async function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 3000
  let value = await read()
  while (!ready(value) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
    value = await read()
  }
  if (!ready(value)) throw new Error('module request did not become ready')
  return value
}

function catchBoardError(fn: () => unknown): BoardError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(BoardError)
    return error as BoardError
  }
  throw new Error('expected a BoardError')
}

describe('module request store', () => {
  it('persists pending requests and isolates reads, answers, cancellations, and expiry', () => {
    const file = join(directory, 'requests.sqlite')
    let db = openDatabase(file)
    let store = new ModuleRequestStore(db)
    const request = store.create('human', { prompt: 'Press reset', choices: ['done', 'blocked'], timeoutMs: 1000 }, 100_000)
    expect(store.read('other-module', request.id)).toBeNull()
    db.close()

    db = openDatabase(file)
    store = new ModuleRequestStore(db)
    expect(store.read('human', request.id)).toMatchObject({ status: 'pending', prompt: 'Press reset' })
    const answered = store.answer(request.id, 'done', 'user:alice', 100_500)
    expect(answered).toMatchObject({ status: 'answered', answer: 'done', answeredBy: 'user:alice' })
    const cancelled = store.create('human', { prompt: 'Reconnect cable' }, 200_000)
    expect(store.cancel(cancelled.id, 'other-module', 200_001)).toBeNull()
    expect(store.cancel(cancelled.id, 'human', 200_001)).toMatchObject({ status: 'cancelled', cancelledBy: 'human' })
    const expired = store.create('console-watch', { prompt: 'Check console', timeoutMs: 1000 }, 300_000)
    expect(store.expire(301_000)).toMatchObject([{ id: expired.id, status: 'expired' }])
    db.close()
  })

  it('rejects choices, stale states, and expired transitions with Chinese errors', () => {
    const db = openDatabase(join(directory, 'validation.sqlite'))
    const store = new ModuleRequestStore(db)
    try {
      const request = store.create('human', { prompt: 'Choose', choices: ['yes', 'no'], timeoutMs: 1000 }, 100_000)
      expect(() => store.answer(request.id, 'maybe', 'user:alice', 100_500)).toThrow(/回答不在可选项中/)
      expect(store.read('human', request.id)?.status).toBe('pending')
      expect(store.answer(request.id, 'yes', 'user:alice', 100_500)).toMatchObject({ status: 'answered', answer: 'yes' })
      expect(() => store.answer(request.id, 'no', 'user:alice', 100_600)).toThrow(/请求状态不是待处理/)
      expect(() => store.cancelByUser(request.id, 'user:alice', 100_600)).toThrow(/请求状态不是待处理/)

      const expired = store.create('human', { prompt: 'Expire', timeoutMs: 1000 }, 200_000)
      expect(() => store.answer(expired.id, 'yes', 'user:alice', 201_000)).toThrow(/请求已过期/)
      expect(store.read('human', expired.id)?.status).toBe('expired')

      const expiredCancel = store.create('human', { prompt: 'Cancel expire', timeoutMs: 1000 }, 300_000)
      expect(() => store.cancelByUser(expiredCancel.id, 'user:alice', 301_000)).toThrow(/请求已过期/)
      expect(store.read('human', expiredCancel.id)?.status).toBe('expired')

      expect(() => store.answer('missing', 'yes', 'user:alice', 400_000)).toThrow(/请求不存在/)
      expect(() => store.cancelByUser('missing', 'user:alice', 400_000)).toThrow(/请求不存在/)
    } finally {
      db.close()
    }
  })

  it('rejects blank, duplicate, oversized and over-quota inputs with Chinese BoardError messages', () => {
    const db = openDatabase(join(directory, 'limits.sqlite'))
    const store = new ModuleRequestStore(db)
    try {
      const reject = (fn: () => unknown, message: RegExp) => {
        const error = catchBoardError(fn)
        expect(error.code).toBe('invalid')
        expect(error.message).toMatch(message)
      }
      reject(() => store.create('human', { prompt: '   ' }), /请求提示词不能为空/)
      reject(() => store.create('human', { prompt: 'x'.repeat(8193) }), /请求提示词超过大小限制/)
      reject(() => store.create('human', { prompt: 'Pick', choices: ['yes', 'yes'] }), /请求选项不能重复/)
      reject(() => store.create('human', { prompt: 'Pick', choices: ['yes', ' yes '] }), /请求选项不能重复/)
      reject(() => store.create('human', { prompt: 'Pick', choices: ['yes', '   '] }), /请求选项不能为空/)
      reject(() => store.create('human', { prompt: 'Pick', choices: Array.from({ length: 17 }, (_, index) => `c${index}`) }), /请求选项过多/)
      reject(() => store.create('human', { prompt: 'Pick', choices: ['x'.repeat(513)] }), /请求选项过长/)
      reject(() => store.create('human', { prompt: 'Pick', timeoutMs: 500 }), /请求超时时间/)
      reject(() => store.create('human', { prompt: 'Pick', timeoutMs: 25 * 60 * 60 * 1000 }), /请求超时时间/)

      const free = store.create('human', { prompt: 'Which cable?', timeoutMs: 1000 }, 100_000)
      reject(() => store.answer(free.id, '', 'user:alice', 100_500), /回答不能为空/)
      reject(() => store.answer(free.id, '   ', 'user:alice', 100_500), /回答不能为空/)
      reject(() => store.answer(free.id, 'x'.repeat(8193), 'user:alice', 100_500), /回答超过长度限制/)
      expect(store.read('human', free.id)?.status).toBe('pending')

      for (let index = 0; index < 32; index += 1) store.create('quota', { prompt: `Ask ${index}` }, 200_000 + index)
      reject(() => store.create('quota', { prompt: 'Too many' }, 300_000), /待回答的模块请求过多/)
    } finally {
      db.close()
    }
  })

  it('keeps 64 ended requests per module, cancels pending ones and deletes rows on uninstall', () => {
    const db = openDatabase(join(directory, 'prune.sqlite'))
    const store = new ModuleRequestStore(db)
    try {
      const ids: string[] = []
      for (let index = 0; index < 70; index += 1) {
        const request = store.create('human', { prompt: `Ask ${index}`, timeoutMs: 60_000 }, 100_000 + index * 1000)
        ids.push(request.id)
        store.answer(request.id, `answer ${index}`, 'user:alice', 100_500 + index * 1000)
      }
      const count = () => Number((db.prepare("SELECT COUNT(*) AS count FROM module_requests WHERE module_id='human' AND status!='pending'").get() as { count: number }).count)
      expect(count()).toBe(64)
      expect(store.read('human', ids[0]!)).toBeNull()
      expect(store.read('human', ids[5]!)).toBeNull()
      expect(store.read('human', ids[6]!)).toMatchObject({ status: 'answered', answer: 'answer 6' })
      expect(store.read('human', ids[69]!)).toMatchObject({ status: 'answered', answer: 'answer 69' })

      const pending = store.create('human', { prompt: 'Still open' }, 400_000)
      expect(store.cancelPending('human', 400_100)).toMatchObject([{ id: pending.id, status: 'cancelled', cancelledBy: 'human' }])
      expect(store.read('human', pending.id)?.status).toBe('cancelled')
      expect(store.deleteModule('human')).toBe(64)
      expect(db.prepare("SELECT COUNT(*) AS count FROM module_requests WHERE module_id='human'").get()).toEqual({ count: 0 })
      expect(store.create('other', { prompt: 'Other module' }, 500_000)).toMatchObject({ moduleId: 'other' })
    } finally {
      db.close()
    }
  })
})

describe('module request history', () => {
  it('records answers and cancellations with the actor and maps failures to BoardError codes', () => {
    const db = openDatabase(join(directory, 'history.sqlite'))
    const svc = new BoardService({
      db,
      modulesDir: join(directory, 'modules'),
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })
    try {
      const answered = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'Press reset', choices: ['done', 'cannot'], timeoutMs: 60_000 })
      expect(catchBoardError(() => svc.answerModuleRequest('user:alice', answered.id, 'maybe'))).toMatchObject({ code: 'invalid', message: expect.stringMatching(/回答不在可选项中/) })
      expect(catchBoardError(() => svc.answerModuleRequest('agent:bot', answered.id, 'done'))).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/只有人/) })
      expect(catchBoardError(() => svc.answerModuleRequest('user:alice', 'missing', 'done'))).toMatchObject({ code: 'not-found' })
      expect(svc.answerModuleRequest('user:alice', answered.id, 'done')).toMatchObject({ status: 'answered', answer: 'done', answeredBy: 'user:alice' })
      expect(catchBoardError(() => svc.answerModuleRequest('user:alice', answered.id, 'done'))).toMatchObject({ code: 'conflict' })
      expect(catchBoardError(() => svc.cancelModuleRequest('user:alice', answered.id))).toMatchObject({ code: 'conflict' })
      expect(svc.history(10).actions[0]).toMatchObject({
        actor: 'user:alice', board: null, kind: 'module-request-answer', detail: `request-fixture:${answered.id}`, ok: true, message: '已回答：done',
      })
      expect(svc.history(10).actions.filter(action => action.kind === 'module-request-answer')).toHaveLength(1)

      const expired = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'Expired', timeoutMs: 1000 }, Date.now() - 5000)
      expect(catchBoardError(() => svc.answerModuleRequest('user:alice', expired.id, 'done'))).toMatchObject({ code: 'conflict', message: '请求已过期' })
      expect(svc.modulesManager.requests.store.read('request-fixture', expired.id)?.status).toBe('expired')
      expect(svc.history(10).actions.filter(action => action.kind === 'module-request-answer')).toHaveLength(1)

      const cancelled = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'Cancel me' })
      expect(catchBoardError(() => svc.cancelModuleRequest('agent:bot', cancelled.id))).toMatchObject({ code: 'forbidden' })
      expect(svc.cancelModuleRequest('user:alice', cancelled.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'user:alice' })
      expect(svc.history(10).actions[0]).toMatchObject({
        actor: 'user:alice', board: null, kind: 'module-request-cancel', detail: `request-fixture:${cancelled.id}`, ok: true, message: '已取消模块请求',
      })
      expect(svc.history(10).actions.filter(action => action.kind === 'module-request-cancel')).toHaveLength(1)
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  })
})

describe('module request IPC', () => {
  it('stores module requests, restricts answers to people, and notifies the requesting process', async () => {
    const db = openDatabase(join(directory, 'ipc.sqlite'))
    const modules = join(directory, 'modules')
    const moduleDir = join(modules, 'misc', 'request-fixture')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let requestId = null
let changed = null
input.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === '$/moduleRequestChanged') changed = message.params.request
  else if (message.method === 'action/read') {
    if (!requestId) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { request: null, changed } }) + '\\n')
      return
    }
    const actionId = message.id
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 200, method: 'module.request-answer@1/read', params: { input: { id: requestId } } }) + '\\n')
    globalThis.actionId = actionId
  } else if (message.id === 100 && message.result) requestId = message.result.id
  else if (message.id === 200) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: globalThis.actionId, result: { request: message.result, changed } }) + '\\n')
})
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'module.request-answer@1/create', params: { input: { prompt: 'Press reset', choices: ['done', 'cannot'] } } }) + '\\n')
`)
    const manifest: ModuleManifest = { id: 'request-fixture', name: 'Request fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.request-answer@1'], ui: { title: 'Request fixture', actions: [{ id: 'read', label: 'Read request' }] } }
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
    const manager = new ModuleManager(modules, db, new Registry())
    try {
      const pending = await waitFor(async () => manager.requests.pending('user:viewer'), value => value.length === 1)
      const request = pending[0]!
      expect(request).toMatchObject({ moduleId: 'request-fixture', status: 'pending', prompt: 'Press reset' })
      expect(() => manager.requests.answer('agent:caller', request.id, 'done')).toThrow(/只有人/) 
      await expect(waitFor(() => manager.runAction('request-fixture', 'read') as Promise<{ request: { id: string } | null }>, value => value.request?.id === request.id)).resolves.toMatchObject({ request: { id: request.id, status: 'pending' } })
      expect(manager.requests.answer('user:alice', request.id, 'done')).toMatchObject({ status: 'answered', answeredBy: 'user:alice' })
      await expect(manager.runAction('request-fixture', 'read')).resolves.toMatchObject({
        request: { id: request.id, status: 'answered', answer: 'done' },
        changed: { id: request.id, status: 'answered', answer: 'done' },
      })
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})

const FIXTURE_SOURCE = `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let requestId = null
let changed = []
let actionId = null
input.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === '$/moduleRequestChanged') changed.push(message.params.request)
  else if (message.method === 'action/read') {
    if (!requestId) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { request: null, changed } }) + '\\n')
      return
    }
    actionId = message.id
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 200, method: 'module.request-answer@1/read', params: { input: { id: requestId } } }) + '\\n')
  } else if (message.id === 100 && message.result) requestId = message.result.id
  else if (message.id === 200) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: actionId, result: { request: message.result, changed } }) + '\\n')
})
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'module.request-answer@1/create', params: { input: { prompt: 'Press reset', choices: ['done', 'cannot'] } } }) + '\\n')
`

function installRequestFixture(): string {
  const modules = join(directory, 'surface-modules')
  const moduleDir = join(modules, 'misc', 'request-fixture')
  mkdirSync(moduleDir, { recursive: true })
  writeFileSync(join(moduleDir, 'index.mjs'), FIXTURE_SOURCE)
  const manifest: ModuleManifest = { id: 'request-fixture', name: 'Request fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.request-answer@1'], ui: { title: 'Request fixture', actions: [{ id: 'read', label: 'Read request' }] } }
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
  return modules
}

describe('module request lifecycle', () => {
  it('cancels pending requests when the module is disabled and deletes them when it is uninstalled', async () => {
    const modules = installRequestFixture()
    writeFileSync(join(modules, 'misc', 'request-fixture', 'manifest.json'), JSON.stringify({
      id: 'request-fixture', name: 'Request fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs',
      contracts: ['module.request-answer@1'], ui: { title: 'Request fixture', actions: [{ id: 'read', label: 'Read request' }] },
    } satisfies ModuleManifest))
    const db = openDatabase(join(directory, 'lifecycle.sqlite'))
    const manager = new ModuleManager(modules, db, new Registry(), { managedRoot: join(directory, 'managed') })
    try {
      const [request] = await waitFor(async () => manager.requests.pending('user:alice'), value => value.length === 1)
      manager.toggle('request-fixture', false)
      expect(manager.requests.store.read('request-fixture', request!.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'request-fixture' })
      expect(manager.requests.pending('user:alice')).toEqual([])

      manager.toggle('request-fixture', true)
      const [second] = await waitFor(async () => manager.requests.pending('user:alice'), value => value.length === 1)
      manager.uninstall('request-fixture')
      expect(manager.requests.store.read('request-fixture', second!.id)).toBeNull()
      expect(db.prepare("SELECT COUNT(*) AS count FROM module_requests WHERE module_id='request-fixture'").get()).toEqual({ count: 0 })
    } finally {
      manager.stopAll()
      db.close()
    }
  }, 15_000)

  it('notifies the module when its request expires and replies in Chinese when it may not ask', async () => {
    const modules = installRequestFixture()
    const db = openDatabase(join(directory, 'expiry.sqlite'))
    const manager = new ModuleManager(modules, db, new Registry())
    try {
      const pending = await waitFor(async () => manager.requests.pending('user:alice'), value => value.length === 1)
      expect(pending[0]).toMatchObject({ status: 'pending' })
      const short = manager.requests.store.create('request-fixture', { prompt: 'Expire soon', timeoutMs: 1000 }, Date.now() - 5000)
      manager.requests.expire()
      expect(manager.requests.store.read('request-fixture', short.id)?.status).toBe('expired')
      await expect(waitFor(
        () => manager.runAction('request-fixture', 'read') as Promise<{ changed: Array<{ id: string, status: string }> }>,
        value => value.changed.some(item => item.id === short.id && item.status === 'expired'),
      )).resolves.toBeDefined()
    } finally {
      manager.stopAll()
      db.close()
    }
  }, 15_000)
  it('tells a module in Chinese when it may not use module.request-answer@1', async () => {
    const modules = join(directory, 'denied-modules')
    const moduleDir = join(modules, 'misc', 'denied-fixture')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let error = null
input.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'action/error') { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { error } }) + '\\n'); return }
  if (message.id === 100) error = message.error?.message ?? 'no error'
})
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'module.request-answer@1/create', params: { input: { prompt: 'Ask' } } }) + '\\n')
`)
    const manifest: ModuleManifest = {
      id: 'denied-fixture', name: 'Denied fixture', category: 'misc', version: '1.0.0', entry: 'node index.mjs',
      contracts: ['module.state@1'], ui: { title: 'Denied fixture', actions: [{ id: 'error', label: 'Error' }] },
    }
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
    const db = openDatabase(join(directory, 'denied.sqlite'))
    const manager = new ModuleManager(modules, db, new Registry())
    try {
      const result = await waitFor(
        () => manager.runAction('denied-fixture', 'error') as Promise<{ error: string | null }>,
        value => value.error !== null,
      )
      expect(result.error).toBe('模块 denied-fixture 无权使用 module.request-answer@1：请确认模块已启用，并在 manifest 的 contracts 中声明 module.request-answer@1。')
    } finally {
      manager.stopAll()
      db.close()
    }
  }, 15_000)
})
