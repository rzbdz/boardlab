/**
 * The one way into a provider. It checks the contract and the input, refuses a mutating method without the target's
 * lease, records the call as a run, and hands the provider a signal that stops when that run is cancelled. Callers
 * never reach a provider directly, so these checks cannot be skipped by one.
 */
import { contractFor } from '../contracts/index.ts'
import { validate } from '../contracts/schema.ts'
import { KernelError } from './errors.ts'
import type { Caller, LeaseAuthority, ProviderCall } from './provider.ts'
import type { Registry } from './registry.ts'
import type { RunStore } from './runs.ts'

export interface InvokeRequest {
  target: string
  contract: string
  method: string
  input?: Record<string, unknown>
  config?: unknown
  caller: Caller
  signal?: AbortSignal
}

export interface RouterDeps {
  registry: Registry
  lease: LeaseAuthority
  runs: RunStore
}

export class Router {
  constructor(private readonly deps: RouterDeps) {}

  async invoke(request: InvokeRequest): Promise<unknown> {
    let spec
    try { spec = contractFor(request.contract) }
    catch (error) { throw new KernelError('unsupported', (error as Error).message) }
    const method = spec.methods[request.method]
    if (!method) throw new KernelError('invalid', `${request.contract} 没有这个方法：${request.method}`)
    const input = request.input ?? {}
    if (method.input) {
      const errors = validate(method.input, input)
      if (errors.length) throw new KernelError('invalid', `参数不合适：${errors.map(error => `${error.path} ${error.message}`).join('；')}`)
    }
    const binding = this.deps.registry.resolve(request.target, request.contract)
    if (!binding) throw new KernelError('unsupported', `没有 provider 能为 ${request.target} 提供 ${request.contract}`)

    const lease = method.mutating ? this.deps.lease.authorize(request.target, request.caller) : null
    const run = method.mutating
      ? this.deps.runs.start({ target: request.target, contract: request.contract, method: request.method, holder: request.caller.holder })
      : null
    const signal = combine(request.signal, run ? this.deps.runs.signalOf(run.id) : null)
    const call: ProviderCall = {
      target: request.target,
      contract: request.contract,
      method: request.method,
      input,
      caller: request.caller,
      config: request.config,
      lease,
      signal,
    }
    try {
      const value = await binding.provider.call(call)
      if (run) this.deps.runs.finish(run.id, 'succeeded')
      return value
    }
    catch (error) {
      if (run) {
        const cancelled = (error instanceof KernelError && error.code === 'cancelled') || signal.aborted
        this.deps.runs.finish(run.id, cancelled ? 'cancelled' : 'failed', (error as Error).message)
      }
      throw error
    }
  }
}

function combine(...signals: Array<AbortSignal | null | undefined>): AbortSignal {
  const present = signals.filter((signal): signal is AbortSignal => signal !== null && signal !== undefined)
  if (!present.length) return new AbortController().signal
  if (present.length === 1) return present[0]!
  return AbortSignal.any(present)
}
