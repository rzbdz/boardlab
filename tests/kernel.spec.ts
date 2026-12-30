/**
 * The kernel's own contracts: version compatibility, target/binding resolution, lease enforcement, routing and runs.
 * These are the P0 acceptance checks: a provider can be replaced without touching the kernel, and one target's
 * capabilities can come from different providers.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { compatible, parseContract, sameMajor } from '../src/contracts/version.ts'
import { validate } from '../src/contracts/schema.ts'
import type { Schema } from '../src/contracts/schema.ts'
import { CONTRACTS, contractFor, checkCompatible } from '../src/contracts/index.ts'
import type { Provider, ProviderCall } from '../src/kernel/provider.ts'
import { KernelError } from '../src/kernel/errors.ts'
import { Registry } from '../src/kernel/registry.ts'
import { RunStore, exitCodeOf } from '../src/kernel/runs.ts'
import { Router } from '../src/kernel/router.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'kernel-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const db = () => openDatabase(join(dir, 'kernel.sqlite'))
const calls: string[] = []

function provider(id: string, contracts: string[], answer: (call: ProviderCall) => unknown = () => null): Provider {
  return {
    id, title: id, contracts,
    async call(call) { calls.push(`${id}:${call.method}`); return answer(call) },
  }
}

describe('contract versions', () => {
  it('reads a name, a major and an optional minor', () => {
    expect(parseContract('lab.power@1')).toEqual({ name: 'lab.power', major: 1, minor: 0 })
    expect(parseContract('lab.console@2.3')).toEqual({ name: 'lab.console', major: 2, minor: 3 })
    expect(() => parseContract('lab.power')).toThrow(/版本/)
    expect(() => parseContract('lab.power@x')).toThrow(/版本/)
    expect(() => parseContract('@1')).toThrow(/版本/)
  })

  it('accepts the same major with enough minor, and nothing else', () => {
    expect(compatible('lab.power@1', 'lab.power@1.0')).toBe(true)
    expect(compatible('lab.power@1.2', 'lab.power@1.4')).toBe(true)
    expect(compatible('lab.power@2', 'lab.power@1.9')).toBe(false)
    expect(compatible('lab.power@2', 'lab.power@3.0')).toBe(false)
    expect(compatible('lab.power@1.3', 'lab.power@1.2')).toBe(false)
    expect(compatible('lab.power@1', 'lab.console@1')).toBe(false)
    expect(sameMajor('lab.power@1.2', 'lab.power@1.9')).toBe(true)
    expect(() => checkCompatible('lab.power@2', 'lab.power@1.9')).toThrow(/major/)
    expect(checkCompatible('lab.power@1', 'lab.power@1.1')).toEqual({ name: 'lab.power', major: 1, minor: 1 })
  })

  it('describes which methods may change hardware and which need a lease', () => {
    expect(contractFor('module.state@1').methods.get).toMatchObject({ mutating: false })
    expect(contractFor('module.state@1').methods.put).toMatchObject({ mutating: false })
    expect(contractFor('module.state@1').methods.delete).toMatchObject({ mutating: false })
    expect(contractFor('module.events@1').methods.subscribe).toMatchObject({ mutating: false })
    expect(contractFor('module.request-answer@1').methods.create).toMatchObject({ mutating: false })
    expect(contractFor('module.request-answer@1').methods.read).toMatchObject({ mutating: false })
    expect(contractFor('module.request-answer@1').methods.cancel).toMatchObject({ mutating: false })
    expect(contractFor('lab.power@1').methods.reset).toMatchObject({ mutating: true })
    expect(contractFor('lab.power@1').methods['enter-download']).toMatchObject({ mutating: true })
    expect(contractFor('lab.download@1').methods.stage).toMatchObject({ mutating: true })
    expect(contractFor('lab.download@1').methods.present).toMatchObject({ mutating: false })
    expect(contractFor('lab.console@1').methods.open).toMatchObject({ mutating: false })
    expect(contractFor('lab.console@1').methods.log).toMatchObject({ mutating: false })
    expect(contractFor('lab.run@1').methods.cancel).toMatchObject({ mutating: false })
    expect(() => contractFor('lab.nope@1')).toThrow(/没有这个契约/)
    for (const [name, spec] of Object.entries(CONTRACTS)) {
      for (const method of Object.values(spec.methods)) {
        expect(`${name}.${method.about}`).not.toMatch(/undefined/)
      }
    }
  })
})

describe('schema validation', () => {
  it('checks the subset the contracts use, with a path in every error', () => {
    const schema: Schema = {
      type: 'object',
      properties: {
        board: { type: 'string', minLength: 1 },
        count: { type: 'integer', minimum: 1 },
        mode: { type: 'string', enum: ['normal', 'download'] },
        files: { type: 'array', items: { type: 'string', pattern: '^/' } },
      },
      required: ['board'],
      additionalProperties: false,
    }
    expect(validate(schema, { board: 'b', count: 2, mode: 'download', files: ['/a'] })).toEqual([])
    expect(validate(schema, { board: '', count: 0, mode: 'x', files: ['a'], extra: 1 }).map(error => error.path)).toEqual([
      '$.board', '$.count', '$.mode', '$.files[0]', '$',
    ])
    expect(validate({ type: 'number' }, 'x')).toHaveLength(1)
    expect(validate({ type: 'object', required: ['a'] }, null)[0]!.path).toBe('$')
    expect(validate({ type: 'array', items: { type: 'integer' } }, [1, 'b'])[0]!.message).toMatch(/integer/)
  })
})

describe('targets and bindings', () => {
  it('resolves one provider for a contract on a target', () => {
    const registry = new Registry()
    registry.addProvider(provider('local', ['lab.power@1', 'lab.console@1']))
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1', 'slot:1'], scope: 'local' })
    registry.bind('board1', 'lab.power@1', 'local')
    expect(registry.resolve('board1', 'lab.power@1')?.provider.id).toBe('local')
    expect(registry.resolve('board1', 'lab.download@1')).toBeNull()
    expect(registry.resolve('missing', 'lab.power@1')).toBeNull()
  })

  it('lets a target take different capabilities from different providers', () => {
    const registry = new Registry()
    registry.addProvider(provider('lab-power', ['lab.power@1']))
    registry.addProvider(provider('console-mux', ['lab.console@1']))
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1'], scope: 'local' })
    registry.bind('board1', 'lab.power@1', 'lab-power')
    registry.bind('board1', 'lab.console@1', 'console-mux')
    expect(registry.resolve('board1', 'lab.power@1')?.provider.id).toBe('lab-power')
    expect(registry.resolve('board1', 'lab.console@1')?.provider.id).toBe('console-mux')
  })

  it('orders providers by preference, then priority, and refuses a tie', () => {
    const registry = new Registry()
    registry.addProvider(provider('a', ['lab.power@1']))
    registry.addProvider(provider('b', ['lab.power@1']))
    registry.addProvider(provider('c', ['lab.power@1']))
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1'], scope: 'local' })
    registry.bind('board1', 'lab.power@1', 'a', { priority: 10 })
    expect(() => registry.bind('board1', 'lab.power@1', 'b', { priority: 10 })).toThrow(/同优先级/)
    registry.bind('board1', 'lab.power@1', 'c', { priority: 20 })
    expect(registry.resolve('board1', 'lab.power@1')?.provider.id).toBe('c')
    registry.bind('board1', 'lab.power@1', 'a', { priority: 10, prefer: true })
    expect(registry.resolve('board1', 'lab.power@1')?.provider.id).toBe('a')
    registry.unbind('board1', 'lab.power@1', 'a')
    expect(registry.resolve('board1', 'lab.power@1')?.provider.id).toBe('c')
  })

  it('merges aliases onto one target and refuses a name claimed by two', () => {
    const registry = new Registry()
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1'], scope: 'local' })
    registry.addTarget({ id: 'board1', kind: 'board', names: ['b1', 'slot:1'], scope: 'local' })
    expect(registry.targets()).toHaveLength(1)
    expect(registry.findByName('b1')?.id).toBe('board1')
    expect(registry.findByName('slot:1')?.id).toBe('board1')
    expect(() => registry.addTarget({ id: 'other', kind: 'board', names: ['board1'], scope: 'local' })).toThrow(/已经属于/)
    registry.removeTarget('board1')
    expect(registry.findByName('b1')).toBeNull()
    expect(registry.resolve('board1', 'lab.power@1')).toBeNull()
  })

  it('refuses a binding to an unknown provider or target, or for a contract it does not offer', () => {
    const registry = new Registry()
    registry.addProvider(provider('local', ['lab.power@1']))
    expect(() => registry.bind('board1', 'lab.power@1', 'local')).toThrow(/没有目标/)
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1'], scope: 'local' })
    expect(() => registry.bind('board1', 'lab.download@1', 'local')).toThrow(/不提供/)
    expect(() => registry.bind('board1', 'lab.power@1', 'nobody')).toThrow(/没有这个 provider/)
    expect(() => registry.addProvider(provider('local', ['lab.power@1']))).toThrow(/重复/)
  })
})

describe('runs', () => {
  it('records each run, never reuses an id, and maps a status to an exit code', () => {
    const runs = new RunStore(db())
    expect(exitCodeOf('succeeded')).toBe(0)
    expect(exitCodeOf('failed')).toBe(1)
    expect(exitCodeOf('cancelled')).toBe(4)
    expect(exitCodeOf('interrupted')).toBe(5)
    const run = runs.start({ target: 'board1', contract: 'lab.power@1', method: 'reset', holder: 'user:troy' })
    expect(run).toMatchObject({ status: 'running', exitCode: null })
    runs.note(run.id, '正在复位')
    runs.finish(run.id, 'succeeded', '复位完成')
    expect(runs.get(run.id)).toMatchObject({ status: 'succeeded', exitCode: 0, message: '复位完成', progress: '正在复位' })
    expect(runs.list()[0]!.id).toBe(run.id)
    expect(() => runs.start({ target: 'board1', contract: 'lab.power@1', method: 'reset', holder: 'user:troy', id: run.id })).toThrow(/编号/)
    // A finished run does not change again.
    runs.finish(run.id, 'failed')
    expect(runs.get(run.id)!.status).toBe('succeeded')
  })

  it('cancels a running run through its signal', async () => {
    const runs = new RunStore(db())
    const run = runs.start({ target: 'board1', contract: 'lab.power@1', method: 'reset', holder: 'user:troy' })
    const signal = runs.signalOf(run.id)!
    expect(signal.aborted).toBe(false)
    expect(runs.cancel(run.id, 'user:troy')).toBe(true)
    expect(signal.aborted).toBe(true)
    expect(runs.get(run.id)).toMatchObject({ status: 'cancelled', exitCode: 4 })
    expect(runs.cancel(run.id, 'user:troy')).toBe(false)
  })

  it('marks what was running when boardd stopped as interrupted', () => {
    const database = db()
    const first = new RunStore(database)
    const run = first.start({ target: 'board1', contract: 'lab.power@1', method: 'reset', holder: 'user:troy' })
    const restarted = new RunStore(database)
    expect(restarted.get(run.id)).toMatchObject({ status: 'interrupted', exitCode: 5 })
  })
})

describe('router', () => {
  const lease = () => ({
    authorize(target: string, caller: { holder: string, token?: string | null }) {
      if (caller.token !== 'lease-token') throw new KernelError('locked', `${target} 正被占用`)
      return { holder: caller.holder, purpose: '测试' }
    },
  })

  function setup() {
    calls.length = 0
    const registry = new Registry()
    registry.addProvider(provider('power-a', ['lab.power@1'], () => ({ message: 'a' })))
    registry.addProvider(provider('console-b', ['lab.console@1'], () => ({ history: [] })))
    registry.addTarget({ id: 'board1', kind: 'board', names: ['board1'], scope: 'local' })
    registry.bind('board1', 'lab.power@1', 'power-a')
    registry.bind('board1', 'lab.console@1', 'console-b')
    const runs = new RunStore(db())
    const router = new Router({ registry, lease: lease(), runs })
    return { registry, runs, router }
  }

  it('routes a method to the provider bound for that contract', async () => {
    const { router } = setup()
    const answer = await router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy', token: 'lease-token' } })
    expect(answer).toEqual({ message: 'a' })
    await router.invoke({ target: 'board1', contract: 'lab.console@1', method: 'open', caller: { holder: 'user:troy' } })
    expect(calls).toEqual(['power-a:reset', 'console-b:open'])
  })

  it('requires a lease for a mutating method and calls no provider without one', async () => {
    const { router } = setup()
    await expect(router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy' } }))
      .rejects.toMatchObject({ code: 'locked' })
    expect(calls).toEqual([])
  })

  it('records a run for every mutating call, with its outcome', async () => {
    const { router, runs } = setup()
    await router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy', token: 'lease-token' } })
    expect(runs.list()[0]).toMatchObject({ target: 'board1', contract: 'lab.power@1', method: 'reset', holder: 'user:troy', status: 'succeeded', exitCode: 0 })
  })

  it('refuses a contract or method it does not know, and input that does not fit', async () => {
    const { router } = setup()
    await expect(router.invoke({ target: 'board1', contract: 'lab.nope@1', method: 'x', caller: { holder: 'user:troy' } })).rejects.toMatchObject({ code: 'unsupported' })
    await expect(router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'nope', caller: { holder: 'user:troy', token: 'lease-token' } })).rejects.toMatchObject({ code: 'invalid' })
    await expect(router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', input: { extra: 1 }, caller: { holder: 'user:troy', token: 'lease-token' } }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(router.invoke({ target: 'board2', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy', token: 'lease-token' } }))
      .rejects.toMatchObject({ code: 'unsupported' })
  })

  it('marks a failed call and a cancelled call in its run', async () => {
    const { registry, runs } = setup()
    registry.addProvider({
      id: 'failing', title: 'failing', contracts: ['lab.power@1'],
      async call() { throw new Error('boom') },
    })
    registry.bind('board1', 'lab.power@1', 'failing', { priority: 100 })
    const router = new Router({ registry, lease: lease(), runs })
    await expect(router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy', token: 'lease-token' } }))
      .rejects.toThrow('boom')
    expect(runs.list()[0]).toMatchObject({ status: 'failed', exitCode: 1, message: 'boom' })

    let started: (() => void) | null = null
    registry.addProvider({
      id: 'slow', title: 'slow', contracts: ['lab.power@1'],
      call: call => new Promise((_resolve, reject) => {
        started = () => reject(new KernelError('cancelled', '已取消'))
        call.signal?.addEventListener('abort', () => reject(new KernelError('cancelled', '已取消')), { once: true })
      }),
    })
    registry.bind('board1', 'lab.power@1', 'slow', { priority: 200 })
    const pending = router.invoke({ target: 'board1', contract: 'lab.power@1', method: 'reset', caller: { holder: 'user:troy', token: 'lease-token' } })
    while (!started) await new Promise(resolve => setTimeout(resolve, 1))
    const run = runs.list()[0]!
    runs.cancel(run.id, 'user:troy')
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(runs.get(run.id)).toMatchObject({ status: 'cancelled', exitCode: 4 })
  })
})

describe('architecture boundary', () => {
  const files = (path: string): string[] => readdirSync(path).flatMap(name => {
    const full = join(path, name)
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : []
  })

  it('keeps the kernel and the contracts free of the server, drivers and vendor names', () => {
    const sources = [...files(join(import.meta.dirname, '../src/kernel')), ...files(join(import.meta.dirname, '../src/contracts'))]
    expect(sources.length).toBeGreaterThan(0)
    for (const file of sources) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toMatch(/from '\.\.\/server\//)
      expect(text).not.toMatch(/\b(home.?assistant|serial.?mux|fastboot|bmc|abmc|boardctrl|gpio)\b/i)
    }
  })
})
