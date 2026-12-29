import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { KernelError } from '../src/kernel/errors.ts'
import { Registry } from '../src/kernel/registry.ts'
import type { Provider, ProviderCall } from '../src/kernel/provider.ts'
import { RunStore } from '../src/kernel/runs.ts'
import { Router } from '../src/kernel/router.ts'

let root: string

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'module-jtag-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('generic debug adapter module target', () => {
  it('requires the board lease and rejects unsafe command fields before the module', async () => {
    const calls: ProviderCall[] = []
    const provider: Provider = {
      id: 'debug-adapter-fixture',
      title: '调试适配器 fixture',
      contracts: ['lab.debug@1'],
      async call(call) {
        calls.push(call)
        return { ok: true }
      },
    }
    const registry = new Registry()
    registry.addProvider(provider)
    registry.addTarget({ id: 'board-1', kind: 'board' })
    registry.bind('board-1', 'lab.debug@1', provider.id)
    const runs = new RunStore(openDatabase(join(root, 'lease.sqlite')))
    const router = new Router({
      registry,
      runs,
      lease: {
        authorize(target, caller) {
          if (caller.token !== 'lease-token') throw new KernelError('locked', `${target} 未持锁`)
          return { holder: caller.holder, purpose: 'debug fixture' }
        },
      },
    })

    await expect(router.invoke({
      target: 'board-1', contract: 'lab.debug@1', method: 'open',
      input: { transport: 'jtag', adapter: 'fixture' }, caller: { holder: 'user:troy' },
    })).rejects.toMatchObject({ code: 'locked' })
    await expect(router.invoke({
      target: 'board-1', contract: 'lab.debug@1', method: 'command',
      input: { sessionId: 'fixture-session', action: 'shell; rm -rf /' }, caller: { holder: 'user:troy', token: 'lease-token' },
    })).rejects.toMatchObject({ code: 'invalid' })
    expect(calls).toHaveLength(0)

    await router.invoke({
      target: 'board-1', contract: 'lab.debug@1', method: 'open',
      input: { transport: 'jtag', adapter: 'fixture', frequencyKhz: 4000 },
      caller: { holder: 'user:troy', token: 'lease-token' },
    })
    expect(calls[0]?.lease?.holder).toBe('user:troy')
    expect(runs.list()[0]?.status).toBe('succeeded')
  })

  it('cancels a long debug command and releases process and port resources', async () => {
    let processOpen = false
    let portOpen = false
    let started = false
    const provider: Provider = {
      id: 'debug-cancellable-fixture',
      title: '可取消调试 fixture',
      contracts: ['lab.debug@1'],
      async call(call) {
        if (call.method === 'open') {
          processOpen = true
          portOpen = true
          return { session: 'fixture-session' }
        }
        if (call.method !== 'command') return { closed: !processOpen && !portOpen }
        started = true
        return await new Promise((resolve, reject) => {
          const cleanup = () => {
            processOpen = false
            portOpen = false
          }
          const onAbort = () => {
            cleanup()
            reject(new KernelError('cancelled', '调试命令已取消'))
          }
          if (call.signal.aborted) return onAbort()
          call.signal.addEventListener('abort', onAbort, { once: true })
          // The fixture intentionally has no completion path. A real module would
          // resolve when its adapter process reports completion.
          void resolve
        })
      },
    }
    const registry = new Registry()
    registry.addProvider(provider)
    registry.addTarget({ id: 'board-1', kind: 'board' })
    registry.bind('board-1', 'lab.debug@1', provider.id)
    const runs = new RunStore(openDatabase(join(root, 'cancel.sqlite')))
    const router = new Router({
      registry,
      runs,
      lease: { authorize: (_target, caller) => {
        if (caller.token !== 'lease-token') throw new KernelError('locked', '未持锁')
        return { holder: caller.holder, purpose: 'debug fixture' }
      } },
    })
    const caller = { holder: 'user:troy', token: 'lease-token' }
    await router.invoke({ target: 'board-1', contract: 'lab.debug@1', method: 'open', input: { transport: 'jtag', adapter: 'fixture' }, caller })
    const pending = router.invoke({ target: 'board-1', contract: 'lab.debug@1', method: 'command', input: { sessionId: 'fixture-session', action: 'scan', timeoutMs: 300000 }, caller })
    for (let i = 0; i < 20 && !started; i++) await new Promise(resolve => setTimeout(resolve, 1))
    const running = runs.list()[0]!
    expect(started).toBe(true)
    expect(running.status).toBe('running')
    expect(runs.cancel(running.id, caller.holder)).toBe(true)
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(processOpen).toBe(false)
    expect(portOpen).toBe(false)
    expect(runs.get(running.id)).toMatchObject({ status: 'cancelled', exitCode: 4 })
  })
})
