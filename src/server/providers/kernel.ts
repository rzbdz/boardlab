/**
 * Read-only builtin providers that expose the kernel's own target registry and lease state through the `lab.target@1`
 * and `lab.lease@1` contracts. They never take a lease and never mutate state.
 */
import { KernelError } from '../../kernel/errors.ts'
import type { Caller, LeaseClaims, Provider } from '../../kernel/provider.ts'
import type { Binding, TargetRecord } from '../../kernel/registry.ts'
import type { TargetBinding, TargetDetail, TargetSummary } from '../../shared/types.ts'

export interface TargetSource {
  targets(): TargetRecord[]
  bindings(target: string): Binding[]
}

export interface LeaseSource {
  held(target: string): LeaseClaims | null
  authorize(target: string, caller: Caller): LeaseClaims
}

export function kernelProviders(targets: TargetSource, lease: LeaseSource): Provider[] {
  return [targetsProvider(targets), leaseProvider(lease)]
}

function summarize(target: TargetRecord): TargetSummary {
  return {
    id: target.id,
    kind: target.kind,
    names: [...target.names],
    scope: target.scope,
    labels: { ...target.labels },
  }
}

function summarizeBinding(binding: Binding): TargetBinding {
  return {
    contract: binding.contract,
    provider: binding.provider.id,
    priority: binding.priority,
    prefer: binding.prefer,
  }
}

function targetsProvider(source: TargetSource): Provider {
  return {
    id: 'kernel-targets',
    title: '内核目标',
    contracts: ['lab.target@1'],
    async call(call) {
      if (call.contract.split('@')[0] !== 'lab.target') {
        throw new KernelError('unsupported', `内核目标 provider 不提供 ${call.contract}`)
      }
      if (call.method === 'list') {
        return source.targets().map(summarize)
      }
      if (call.method === 'describe') {
        const name = String(call.input.target)
        const found = source.targets().find(target => target.id === name || target.names.includes(name))
        if (!found) throw new KernelError('not-found', `没有目标：${name}`)
        const detail: TargetDetail = {
          ...summarize(found),
          bindings: source.bindings(found.id).map(summarizeBinding),
        }
        return detail
      }
      throw new KernelError('invalid', `${call.contract} 没有这个方法：${call.method}`)
    },
  }
}

function leaseProvider(source: LeaseSource): Provider {
  return {
    id: 'kernel-lease',
    title: '内核租约',
    contracts: ['lab.lease@1'],
    async call(call) {
      if (call.contract.split('@')[0] !== 'lab.lease') {
        throw new KernelError('unsupported', `内核租约 provider 不提供 ${call.contract}`)
      }
      const target = String(call.input.target)
      if (call.method === 'held') {
        const held = source.held(target)
        return held ? { holder: held.holder, purpose: held.purpose } : null
      }
      if (call.method === 'authorize') {
        const claims = source.authorize(target, call.caller)
        return { holder: claims.holder, purpose: claims.purpose }
      }
      throw new KernelError('invalid', `${call.contract} 没有这个方法：${call.method}`)
    },
  }
}
