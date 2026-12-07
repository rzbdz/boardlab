/** What the kernel needs from anything that implements a contract. A provider is a plain object; the kernel never
 *  reaches into it beyond `call`, so it can be replaced, composed per target, or moved behind a process later. */
export interface Caller { holder: string, token?: string | null }

/** Who the target's lease says is acting, once the router has checked it. */
export interface LeaseClaims { holder: string, purpose: string }

export interface ProviderCall {
  target: string
  contract: string
  method: string
  input: Record<string, unknown>
  /** Who invoked this call. */
  caller: Caller
  /** What this binding was configured with; the provider alone interprets it. */
  config: unknown
  /** Present for a mutating method: the lease the router checked, so the provider knows who acts. */
  lease: LeaseClaims | null
  /** Aborted when the run is cancelled or the caller goes away. */
  signal: AbortSignal
}

export interface Provider {
  id: string
  title: string
  /** Contract versions this provider offers, e.g. `lab.power@1`. */
  contracts: string[]
  call(call: ProviderCall): Promise<unknown>
}

/** The one thing a provider may not do for itself: decide whether the caller holds the target. */
export interface LeaseAuthority {
  authorize(target: string, caller: Caller): LeaseClaims
}
