/** The kernel's public surface: a registry of what exists, a run store, and one router that ties them to a provider. */
import type { Registry } from './registry.ts'
import type { Router } from './router.ts'
import type { RunStore } from './runs.ts'

export class Kernel {
  constructor(
    readonly registry: Registry,
    readonly runs: RunStore,
    readonly router: Router,
  ) {}
}

export { KernelError } from './errors.ts'
export type { KernelErrorCode } from './errors.ts'
export type { Caller, LeaseAuthority, LeaseClaims, Provider, ProviderCall } from './provider.ts'
export type { Binding, BindingOptions, TargetRecord, TargetSpec } from './registry.ts'
export { Registry } from './registry.ts'
export { Router } from './router.ts'
export type { InvokeRequest, RouterDeps } from './router.ts'
export { RunStore, exitCodeOf } from './runs.ts'
export type { FinishedStatus, RunRecord, RunStart, RunStatus } from './runs.ts'
