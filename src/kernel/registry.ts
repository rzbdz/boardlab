/**
 * Which provider serves which contract on which target. The registry knows no vendor and no hardware: a target is an
 * id with names, a binding is a contract it can be used through, and resolution is preference, then priority, then a
 * refusal when two providers tie. A target's capabilities may come from several providers.
 */
import { compatible, canonical } from '../contracts/version.ts'
import { KernelError } from './errors.ts'
import type { Provider } from './provider.ts'

export interface TargetSpec {
  id: string
  kind: string
  /** Every name this target answers to: its id, a slot, a serial, a lab's own name. */
  names?: string[]
  scope?: string
  labels?: Record<string, string>
}

export interface TargetRecord extends TargetSpec {
  names: string[]
  scope: string
  labels: Record<string, string>
}

export interface BindingOptions { priority?: number, prefer?: boolean }

export interface Binding {
  target: string
  contract: string
  provider: Provider
  priority: number
  prefer: boolean
}

export class Registry {
  private readonly providers = new Map<string, Provider>()
  private readonly targetsById = new Map<string, TargetRecord>()
  private readonly owners = new Map<string, string>()
  /** target id + NUL + canonical contract → bindings, in the order they were added. */
  private readonly bindingsByKey = new Map<string, Binding[]>()

  addProvider(provider: Provider): Provider {
    if (this.providers.has(provider.id)) throw new KernelError('conflict', `provider ${provider.id} 重复`)
    this.providers.set(provider.id, provider)
    return provider
  }

  provider(id: string): Provider | null {
    return this.providers.get(id) ?? null
  }

  removeProvider(id: string): void {
    if (!this.providers.delete(id)) return
    for (const [key, list] of [...this.bindingsByKey.entries()]) {
      const kept = list.filter(item => item.provider.id !== id)
      if (!kept.length) this.bindingsByKey.delete(key)
      else this.bindingsByKey.set(key, kept)
    }
  }

  providerList(): Provider[] {
    return [...this.providers.values()]
  }

  /** Add a target, or merge more names and labels into the one that already has this id. */
  addTarget(spec: TargetSpec): TargetRecord {
    const names = spec.names?.length ? [...new Set([spec.id, ...spec.names])] : [spec.id]
    for (const name of names) {
      const owner = this.owners.get(name)
      if (owner && owner !== spec.id) throw new KernelError('conflict', `名字 ${name} 已经属于 ${owner}`)
    }
    const existing = this.targetsById.get(spec.id)
    if (existing) {
      existing.names = [...new Set([...existing.names, ...names])]
      existing.labels = { ...existing.labels, ...(spec.labels ?? {}) }
      if (spec.scope) existing.scope = spec.scope
      if (spec.kind) existing.kind = spec.kind
      for (const name of existing.names) this.owners.set(name, spec.id)
      return existing
    }
    const record: TargetRecord = {
      id: spec.id, kind: spec.kind, names, scope: spec.scope ?? 'local', labels: spec.labels ?? {},
    }
    this.targetsById.set(spec.id, record)
    for (const name of names) this.owners.set(name, spec.id)
    return record
  }

  removeTarget(id: string): void {
    const target = this.targetsById.get(id)
    if (!target) return
    for (const name of target.names) if (this.owners.get(name) === id) this.owners.delete(name)
    this.targetsById.delete(id)
    for (const key of [...this.bindingsByKey.keys()]) if (key.startsWith(`${id}\u0000`)) this.bindingsByKey.delete(key)
  }

  targets(): TargetRecord[] {
    return [...this.targetsById.values()]
  }

  target(id: string): TargetRecord | null {
    return this.targetsById.get(id) ?? null
  }

  findByName(name: string): TargetRecord | null {
    const id = this.owners.get(name)
    return id ? this.targetsById.get(id) ?? null : null
  }

  bind(target: string, contract: string, providerId: string, options: BindingOptions = {}): Binding {
    if (!this.targetsById.has(target)) throw new KernelError('not-found', `没有目标 ${target}`)
    const provider = this.providers.get(providerId)
    if (!provider) throw new KernelError('not-found', `没有这个 provider：${providerId}`)
    if (!provider.contracts.some(offered => { try { return compatible(contract, offered) } catch { return false } })) {
      throw new KernelError('invalid', `provider ${providerId} 不提供 ${contract}`)
    }
    const key = this.key(target, contract)
    const list = this.bindingsByKey.get(key) ?? []
    const priority = options.priority ?? 0
    const prefer = options.prefer === true
    const tied = list.find(item => item.provider.id !== providerId && item.priority === priority && !item.prefer && !prefer)
    if (tied) throw new KernelError('conflict', `${target} 的 ${contract} 上 ${providerId} 和 ${tied.provider.id} 同优先级 ${priority}`)
    const binding: Binding = { target, contract, provider, priority, prefer }
    const existing = list.findIndex(item => item.provider.id === providerId)
    if (existing >= 0) list[existing] = binding
    else list.push(binding)
    this.bindingsByKey.set(key, list)
    return binding
  }

  unbind(target: string, contract: string, providerId: string): boolean {
    const key = this.key(target, contract)
    const list = this.bindingsByKey.get(key)
    if (!list) return false
    const kept = list.filter(item => item.provider.id !== providerId)
    if (!kept.length) this.bindingsByKey.delete(key)
    else this.bindingsByKey.set(key, kept)
    return kept.length !== list.length
  }

  bindings(target: string, contract?: string): Binding[] {
    if (contract) return [...(this.bindingsByKey.get(this.key(target, contract)) ?? [])]
    return [...this.bindingsByKey.entries()]
      .filter(([key]) => key.startsWith(`${target}\u0000`))
      .flatMap(([, list]) => list)
  }

  /** Explicit preference first, then the highest priority; two equal choices are an error, never a silent pick. */
  resolve(target: string, contract: string): Binding | null {
    const list = this.bindings(target, contract)
    if (!list.length) return null
    const preferred = list.filter(item => item.prefer)
    const pool = preferred.length ? preferred : list
    const top = Math.max(...pool.map(item => item.priority))
    const best = pool.filter(item => item.priority === top)
    if (best.length > 1) {
      throw new KernelError('conflict', `${target} 的 ${contract} 有多个同优先级的 provider：${best.map(item => item.provider.id).join('、')}`)
    }
    return best[0]!
  }

  private key(target: string, contract: string): string {
    return `${target}\u0000${canonical(contract)}`
  }
}
