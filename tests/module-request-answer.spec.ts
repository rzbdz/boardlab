import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { printRequests } from '../src/cli/requests.ts'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { ModuleRequestStore } from '../src/server/modules/request-store.ts'
import { ModuleRequestBroker } from '../src/server/modules/requests.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'
import { BoardError, BoardService } from '../src/server/service.ts'
import { BoardsClient } from '../src/shared/client.ts'
import { freePort } from './helpers/ports.ts'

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
      expect(() => store.answer(request.id, 'no', 'user:alice', 100_600)).toThrow('请求已被回答，不能再回答或取消')
      expect(() => store.cancelByUser(request.id, 'user:alice', 100_600)).toThrow('请求已被回答，不能再回答或取消')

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

  it('returns requests that end while 64 newer-looking ended requests exist, after the clock was set back', () => {
    const db = openDatabase(join(directory, 'clock.sqlite'))
    const store = new ModuleRequestStore(db)
    try {
      // These requests ended while the clock was an hour ahead, so a request ending now ranks below all of them.
      const ahead = 10_000_000
      for (let index = 0; index < 64; index += 1) {
        const old = store.create('human', { prompt: `Old ${index}`, timeoutMs: 60_000 }, ahead + index)
        store.answer(old.id, 'done', 'user:alice', ahead + index + 1)
      }
      const now = 1_000_000
      const expiring = store.create('human', { prompt: 'Expires', timeoutMs: 1000 }, now - 5000)
      expect(store.expire(now)).toMatchObject([{ id: expiring.id, status: 'expired' }])
      const answered = store.create('human', { prompt: 'Answer me' }, now)
      expect(store.answer(answered.id, 'yes', 'user:alice', now)).toMatchObject({ id: answered.id, status: 'answered', answer: 'yes' })
      const byModule = store.create('human', { prompt: 'Module cancels' }, now)
      expect(store.cancel(byModule.id, 'human', now)).toMatchObject({ id: byModule.id, status: 'cancelled', cancelledBy: 'human' })
      const byUser = store.create('human', { prompt: 'Person cancels' }, now)
      expect(store.cancelByUser(byUser.id, 'user:alice', now)).toMatchObject({ id: byUser.id, status: 'cancelled', cancelledBy: 'user:alice' })
      const disabled = store.create('human', { prompt: 'Module disabled' }, now)
      expect(store.cancelPending('human', now)).toMatchObject([{ id: disabled.id, status: 'cancelled' }])
      expect(Number((db.prepare("SELECT COUNT(*) AS count FROM module_requests WHERE status!='pending'").get() as { count: number }).count)).toBe(64)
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
  it('keeps the expiry timer and boardd running when expiring fails, and logs the failure once', () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = openDatabase(join(directory, 'timer.sqlite'))
    const notified: string[] = []
    const broker = new ModuleRequestBroker(db, { notify: (_, request) => notified.push(`${request.id}:${request.status}`), changed: () => {}, audit: () => {} })
    try {
      const request = broker.store.create('human', { prompt: 'Expire later', timeoutMs: 1000 })
      const expire = broker.store.expire.bind(broker.store)
      broker.store.expire = () => { throw new Error('database is locked') }
      broker.start()
      expect(() => vi.advanceTimersByTime(3000)).not.toThrow()
      expect(errors.mock.calls.map(call => String(call[0]))).toEqual(['Failed to expire module requests: database is locked'])

      broker.store.expire = expire
      vi.advanceTimersByTime(1000)
      expect(notified).toEqual([`${request.id}:expired`])
    } finally {
      broker.stop()
      errors.mockRestore()
      vi.useRealTimers()
      db.close()
    }
  })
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

function cli(args: string[], stateDir: string): Promise<{ status: number | null, stdout: string, stderr: string }> {
  const child = spawn(process.execPath, [resolve('dist/cli.js'), ...args, '--state-dir', stateDir], {
    env: { PATH: process.env.PATH ?? '', HOME: directory, USER: 'alice' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  return new Promise((done, fail) => {
    child.on('error', fail)
    child.on('close', status => done({ status, stdout, stderr }))
  })
}

describe('module request CLI list', () => {
  it('prints each line of a multi-line prompt indented under its request', () => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((text: unknown) => { lines.push(String(text)) })
    try {
      printRequests([{
        id: 'r1', moduleId: 'human', prompt: 'Unplug the power.\nWait 5 s.\r\nPlug it back in.', choices: ['done', 'cannot'], status: 'pending', answer: null,
        createdAt: '2026-12-30T00:00:00.000Z', expiresAt: '2026-12-30T00:05:00.000Z', answeredBy: null, cancelledBy: null, updatedAt: '2026-12-30T00:00:00.000Z',
        requester: null,
      }])
    } finally {
      log.mockRestore()
    }
    expect(lines.join('\n').split('\n')).toEqual([
      'r1  human  到期 2026-12-30T00:05:00.000Z',
      '  Unplug the power.',
      '  Wait 5 s.',
      '  Plug it back in.',
      '  可选：1. done；2. cannot',
    ])
  })

  it('says who asked, relative to the person reading', () => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((text: unknown) => { lines.push(String(text)) })
    const request = {
      id: 'r2', moduleId: 'human-requests', prompt: 'Press reset', choices: [], status: 'pending' as const, answer: null,
      createdAt: '2026-12-30T00:00:00.000Z', expiresAt: '2026-12-30T00:05:00.000Z', answeredBy: null, cancelledBy: null,
      updatedAt: '2026-12-30T00:00:00.000Z', requester: 'agent:alice:claude/s1',
    }
    try {
      printRequests([request, { ...request, id: 'r3', requester: 'agent:bob:codex/s2' }], 'user:alice')
      printRequests([request], 'user:carol')
    } finally {
      log.mockRestore()
    }
    expect(lines.map(text => text.split('\n')[0])).toEqual([
      'r2  human-requests  你的 claude 提问  到期 2026-12-30T00:05:00.000Z',
      'r3  human-requests  bob 的 codex 提问  到期 2026-12-30T00:05:00.000Z',
      'r2  human-requests  alice 的 claude 提问  到期 2026-12-30T00:05:00.000Z',
    ])
  })
})

describe('module request person surfaces', () => {
  it('lists, answers and cancels requests over HTTP and the CLI, rejecting agents', async () => {
    const modules = installRequestFixture()
    const stateDir = join(directory, 'surface')
    mkdirSync(stateDir, { recursive: true })
    const db = openDatabase(join(stateDir, 'boards.sqlite'))
    const svc = new BoardService({
      db,
      modulesDir: modules,
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })
    const port = await freePort()
    const socketPath = join(stateDir, 'boardd.sock')
    const server = await serve(svc, { port, socketPath, uiDir: null })
    try {
      const pending = await waitFor(async () => svc.modulesManager.requests.pending('user:alice'), value => value.length === 1)
      const request = pending[0]!
      const baseUrl = `http://127.0.0.1:${port}`

      // A person on the page lists requests through the HTTP API; an agent is refused.
      const listed = await fetch(`${baseUrl}/api/modules/requests`, { headers: { 'X-Boards-User': 'alice' } })
      expect(listed.status).toBe(200)
      expect((await listed.json() as { requests: Array<{ id: string, prompt: string }> }).requests).toEqual([
        expect.objectContaining({ id: request.id, moduleId: 'request-fixture', prompt: 'Press reset', choices: ['done', 'cannot'] }),
      ])
      const agentClient = client(socketPath, 'agent:alice:codex/s1')
      await expect(agentClient.moduleRequests()).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/只有人/) })
      await expect(agentClient.answerModuleRequest(request.id, 'done')).rejects.toMatchObject({ status: 403 })

      // The CLI lists the same pending request as a person.
      const list = await cli(['requests', '--as', 'user:alice'], stateDir)
      expect(list.status, list.stderr).toBe(0)
      expect(list.stdout).toContain(request.id)
      expect(list.stdout).toContain('Press reset')
      expect(list.stdout).toContain('1. done')
      const listJson = await cli(['requests', 'list', '--json', '--as', 'user:alice'], stateDir)
      expect(listJson.status).toBe(0)
      expect(JSON.parse(listJson.stdout)).toEqual({ requests: [expect.objectContaining({ id: request.id, requester: null })] })

      // An agent cannot answer or cancel through the CLI.
      const agentCli = await cli(['requests', 'answer', request.id, 'done', '--as', 'agent:alice:codex/s1'], stateDir)
      expect(agentCli.status).toBe(1)
      expect(agentCli.stderr).toMatch(/只有人/)

      // Bad choices are refused by the CLI and leave the request pending.
      const bad = await cli(['requests', 'answer', request.id, '--choice', '3', '--as', 'user:alice'], stateDir)
      expect(bad.status).toBe(1)
      expect(bad.stderr).toMatch(/没有这个选项/)
      expect((await client(socketPath, 'user:alice').moduleRequests()).requests.map(item => item.id)).toEqual([request.id])

      // The person answers by choice number; the module process is notified.
      const answered = await cli(['requests', 'answer', request.id, '--choice', '1', '--as', 'user:alice'], stateDir)
      expect(answered.status, answered.stderr).toBe(0)
      expect(answered.stdout).toContain('已回答 request-fixture')

      const empty = await cli(['requests', '--as', 'user:alice'], stateDir)
      expect(empty.status).toBe(0)
      expect(empty.stdout).toContain('没有待回答的模块请求')

      // Answer a free-text request with a positional answer, then cancel a third one through the CLI.
      const free = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'Which cable?' })
      const freeAnswered = await cli(['requests', 'answer', free.id.slice(0, 8), 'USB-C', '--as', 'user:alice'], stateDir)
      expect(freeAnswered.status, freeAnswered.stderr).toBe(0)
      expect(svc.modulesManager.requests.store.read('request-fixture', free.id)).toMatchObject({ status: 'answered', answer: 'USB-C', answeredBy: 'user:alice' })
      const second = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'Unplug' })
      const cancelled = await cli(['requests', 'cancel', second.id.slice(0, 8), '--as', 'user:alice'], stateDir)
      expect(cancelled.status, cancelled.stderr).toBe(0)
      expect(cancelled.stdout).toContain('已取消 request-fixture')
      expect(svc.modulesManager.requests.store.read('request-fixture', second.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'user:alice' })

      // A request an agent asked through the module names it, in words and in JSON.
      const asked = svc.modulesManager.requests.store.create('request-fixture', { prompt: 'From an agent', requester: 'agent:alice:codex/s1' })
      const named = await cli(['requests', '--as', 'user:alice'], stateDir)
      expect(named.status, named.stderr).toBe(0)
      expect(named.stdout).toContain(`${asked.id}  request-fixture  你的 codex 提问  到期`)
      const namedJson = await cli(['requests', '--json', '--as', 'user:alice'], stateDir)
      expect(JSON.parse(namedJson.stdout).requests).toEqual([expect.objectContaining({ id: asked.id, requester: 'agent:alice:codex/s1' })])
    } finally {
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  }, 15_000)

  it('answers a request through the HTTP API with the page identity header', async () => {
    const modules = installRequestFixture()
    const stateDir = join(directory, 'page')
    mkdirSync(stateDir, { recursive: true })
    const db = openDatabase(join(stateDir, 'boards.sqlite'))
    const svc = new BoardService({
      db,
      modulesDir: modules,
      hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
    })
    const port = await freePort()
    const server = await serve(svc, { port, socketPath: join(stateDir, 'boardd.sock'), uiDir: null })
    try {
      const pending = await waitFor(async () => svc.modulesManager.requests.pending('user:alice'), value => value.length === 1)
      const request = pending[0]!
      const baseUrl = `http://127.0.0.1:${port}`
      const bad = await fetch(`${baseUrl}/api/modules/requests/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Boards-User': 'alice' }, body: JSON.stringify({ id: request.id, answer: 'maybe' }),
      })
      expect(bad.status).toBe(400)
      expect(await bad.json()).toMatchObject({ error: '回答不在可选项中' })
      const answered = await fetch(`${baseUrl}/api/modules/requests/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Boards-User': 'bob' }, body: JSON.stringify({ id: request.id, answer: 'cannot' }),
      })
      expect(answered.status).toBe(200)
      expect(await answered.json()).toMatchObject({ id: request.id, status: 'answered', answer: 'cannot', answeredBy: 'user:bob' })
    } finally {
      await server.close()
      svc.modulesManager.stopAll()
      db.close()
    }
  }, 15_000)
})

function client(socketPath: string, holder: string) { return new BoardsClient(socketPath, holder) }

const ALICE = 'agent:alice:claude/s1'
const BOB = 'agent:bob:codex/s2'

/** A module that asks boardd on behalf of whoever it names: the caller of a tool call, or any holder it likes. */
const ASKER_SOURCE = `
import { createInterface } from 'node:readline'
const input = createInterface({ input: process.stdin })
let next = 1000
const waiting = new Map()
const cancelled = []
const ask = (method, payload) => new Promise(done => {
  const id = next++
  waiting.set(id, done)
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'module.request-answer@1/' + method, params: { input: payload } }) + '\\n')
})
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
input.on('line', async line => {
  const message = JSON.parse(line)
  if (message.method === '$/cancelRequest') { cancelled.push(message.params.id); return }
  if (message.method === undefined && waiting.has(message.id)) {
    const done = waiting.get(message.id)
    waiting.delete(message.id)
    done(message.error ? { error: message.error.message } : { request: message.result })
    return
  }
  const params = message.params ?? {}
  const args = params.arguments ?? {}
  if (message.method === 'mcp/call' && params.name === 'ask') {
    const requester = 'as' in args ? args.as : params.caller.holder
    reply(message.id, await ask('create', { prompt: args.prompt ?? 'Press reset', ...(requester === null ? {} : { requester }) }))
  } else if (message.method === 'mcp/call' && params.name === 'hang') {
    // Never answers, as a tool still waiting for a person does.
  } else if (message.method === 'mcp/call' && params.name === 'withdraw') {
    reply(message.id, await ask('cancel', { id: args.id }))
  } else if (message.method === 'action/ask-as') {
    reply(message.id, await ask('create', { prompt: 'Outside a call', requester: params.as }))
  } else if (message.method === 'action/state') {
    reply(message.id, { cancelled })
  }
})
`

function installAsker(): string {
  const modules = join(directory, 'asker-modules')
  const moduleDir = join(modules, 'misc', 'asker')
  mkdirSync(moduleDir, { recursive: true })
  writeFileSync(join(moduleDir, 'index.mjs'), ASKER_SOURCE)
  const manifest: ModuleManifest = {
    id: 'asker', name: 'Asker', category: 'misc', version: '1.0.0', entry: 'node index.mjs', contracts: ['module.request-answer@1'],
    mcp: { tools: [{ name: 'ask', description: 'Ask' }, { name: 'hang', description: 'Hang' }, { name: 'withdraw', description: 'Withdraw' }] },
    ui: { title: 'Asker', actions: [{ id: 'ask-as', label: 'Ask as' }, { id: 'state', label: 'State' }] },
  }
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
  return modules
}

type Asked = { request?: { id: string, requester: string | null }, error?: string }

describe('module request requester', () => {
  it('accepts as requester only a holder whose call to the module is in progress', async () => {
    const db = openDatabase(join(directory, 'requester.sqlite'))
    const manager = new ModuleManager(installAsker(), db, new Registry())
    const tool = (name: string, args: Record<string, unknown>, holder: string) =>
      manager.invokeMcpTool('asker', name, { arguments: args, caller: { holder }, config: {}, lease: null }) as Promise<Asked>
    try {
      const own = await tool('ask', { prompt: 'Alice asks' }, ALICE)
      expect(own.error).toBeUndefined()
      expect(own.request).toMatchObject({ requester: ALICE })
      expect(manager.requests.pending('user:viewer')).toEqual([expect.objectContaining({ prompt: 'Alice asks', requester: ALICE })])

      // A module cannot name somebody else, even while somebody is calling it.
      const impersonated = await tool('ask', { prompt: 'As Bob', as: BOB }, ALICE)
      expect(impersonated.error).toBe(`模块 asker 不能以 ${BOB} 的名义提问：requester 只能是正在调用该模块的持有人（本次调用的 caller.holder），否则请省略 requester。`)
      // Nor somebody whose call has ended, nor a person or anybody outside any call, nor something that is no holder.
      expect((await manager.runAction('asker', 'ask-as', { as: ALICE }) as Asked).error).toMatch(/不能以 agent:alice:claude\/s1 的名义提问/)
      expect((await manager.runAction('asker', 'ask-as', { as: 'user:viewer' }) as Asked).error).toMatch(/不能以 user:viewer 的名义提问/)
      expect((await tool('ask', { as: 'boardd' }, 'boardd')).error).toMatch(/不能以 boardd 的名义提问/)
      expect((await tool('ask', { as: '' }, ALICE)).error).toMatch(/requester/)

      // Bob is named while his own call is waiting, even when Alice's call runs at the same time.
      const hanging = tool('hang', {}, BOB)
      hanging.catch(() => {})
      const bob = await tool('ask', { prompt: 'Bob asks', as: BOB }, ALICE)
      expect(bob.request).toMatchObject({ requester: BOB })

      // Without requester the module asks on its own, as before.
      expect((await tool('ask', { as: null }, ALICE)).request).toMatchObject({ requester: null })
      expect(manager.requests.pending('user:viewer').filter(request => request.requester === null)).toHaveLength(1)
    } finally {
      manager.stopAll()
      db.close()
    }
  }, 15_000)

  it('tells the module when the agent stops waiting, and then refuses that agent as requester', async () => {
    const db = openDatabase(join(directory, 'abort.sqlite'))
    const svc = new BoardService({ db, modulesDir: installAsker(), hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } } })
    try {
      const adapter = svc.mcpToolAdapter()
      const abort = new AbortController()
      const hanging = adapter.callTool('mod_asker_hang', {}, { holder: ALICE }, abort.signal)!
      const outcome = hanging.then(() => 'answered', (error: Error) => error.message)
      await waitFor(async () => svc.modulesManager.getProvider('asker')!.hasCallFrom(ALICE), Boolean)
      abort.abort()
      expect(await outcome).toBe('调用已取消')
      expect(svc.modulesManager.getProvider('asker')!.hasCallFrom(ALICE)).toBe(false)
      const state = await waitFor(() => svc.modulesManager.runAction('asker', 'state') as Promise<{ cancelled: number[] }>, value => value.cancelled.length === 1)
      expect(state.cancelled).toEqual([expect.any(Number)])
      expect((await svc.modulesManager.runAction('asker', 'ask-as', { as: ALICE }) as Asked).error).toMatch(/不能以/)
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  }, 15_000)

  it('reads a database from before requester, adding the column and leaving old requests without one', () => {
    const file = join(directory, 'old.sqlite')
    let db = openDatabase(file)
    db.exec('DROP TABLE IF EXISTS module_requests')
    db.exec(`CREATE TABLE module_requests (
      id TEXT PRIMARY KEY, module_id TEXT NOT NULL, prompt TEXT NOT NULL, choices TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
      answer TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, answered_by TEXT, cancelled_by TEXT, updated_at TEXT NOT NULL)`)
    db.prepare(`INSERT INTO module_requests VALUES ('old-1','human','Old question','[]','pending',NULL,?,?,NULL,NULL,?)`)
      .run(new Date(100_000).toISOString(), new Date(Date.now() + 60_000).toISOString(), new Date(100_000).toISOString())
    db.close()

    db = openDatabase(file)
    try {
      const store = new ModuleRequestStore(db)
      expect(store.read('human', 'old-1')).toMatchObject({ prompt: 'Old question', requester: null })
      const asked = store.create('human', { prompt: 'New question', requester: ALICE })
      expect(store.read('human', asked.id)).toMatchObject({ requester: ALICE })
      expect(store.pending().map(request => [request.id, request.requester])).toEqual([['old-1', null], [asked.id, ALICE]])
      // Opening it again finds the column already there.
      expect(new ModuleRequestStore(db).read('human', asked.id)?.requester).toBe(ALICE)
    } finally {
      db.close()
    }
  })

  it('names the requester in the history, and records a withdrawal by its requester as withdrawn', async () => {
    const db = openDatabase(join(directory, 'requester-history.sqlite'))
    const svc = new BoardService({ db, modulesDir: installAsker(), hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } } })
    const adapter = svc.mcpToolAdapter()
    const call = async (name: string, args: Record<string, unknown>, holder: string) => await adapter.callTool(name, args, { holder })! as Asked
    try {
      const answered = (await call('mod_asker_ask', { prompt: 'Answer me' }, ALICE)).request!
      svc.answerModuleRequest('user:carol', answered.id, 'done')
      expect(svc.history(10).actions.find(action => action.kind === 'module-request-answer')).toMatchObject({
        actor: 'user:carol', detail: `asker:${answered.id}`, message: `已回答：done（请求方：${ALICE}）`,
      })

      const cancelled = (await call('mod_asker_ask', { prompt: 'Cancel me' }, ALICE)).request!
      svc.cancelModuleRequest('user:carol', cancelled.id)
      expect(svc.history(10).actions.find(action => action.kind === 'module-request-cancel')).toMatchObject({
        actor: 'user:carol', detail: `asker:${cancelled.id}`, message: `已取消模块请求（请求方：${ALICE}）`,
      })

      // The agent withdraws its own request through the module: the history names the agent and says it was withdrawn.
      const withdrawn = (await call('mod_asker_ask', { prompt: 'Withdraw me' }, ALICE)).request!
      expect((await call('mod_asker_withdraw', { id: withdrawn.id }, ALICE)).request).toMatchObject({ status: 'cancelled', cancelledBy: 'asker', requester: ALICE })
      expect(svc.pendingModuleRequests('user:carol').map(request => request.id)).not.toContain(withdrawn.id)
      expect(svc.history(10).actions.find(action => action.kind === 'module-request-cancel')).toMatchObject({
        actor: ALICE, detail: `asker:${withdrawn.id}`, ok: true, message: '已撤回模块请求',
      })

      // A request the module asked on its own is withdrawn in the module's name, as before.
      const own = (await call('mod_asker_ask', { prompt: 'Mine', as: null }, ALICE)).request!
      await call('mod_asker_withdraw', { id: own.id }, BOB)
      expect(svc.history(10).actions.find(action => action.kind === 'module-request-cancel')).toMatchObject({
        actor: 'asker', detail: `asker:${own.id}`, message: '已撤回模块请求',
      })
    } finally {
      svc.modulesManager.stopAll()
      db.close()
    }
  }, 15_000)
})
