# Kernel (`src/kernel/`)

The vendor-neutral core: what targets exist, which provider serves which contract on each, and the single router every provider call passes through. It imports only `src/contracts/` and Node built-ins (`node:sqlite`, `node:crypto`).

## Files

| File | Role |
| --- | --- |
| `registry.ts` | `Registry`: targets (an id, its names, scope and labels) and bindings (a contract a provider serves for a target). Resolution is preference, then priority, then a refusal when two providers tie. |
| `router.ts` | `Router.invoke`: looks up the contract and method, validates the input, resolves the binding, demands the lease for `mutating` methods, records a run and passes a cancellation signal to the provider. |
| `runs.ts` | `RunStore`: the record of mutating calls (who, what, when, outcome) in SQLite, and the signals that cancel them. |
| `provider.ts` | The `Provider`, `ProviderCall`, `Caller`, `LeaseAuthority` and `LeaseClaims` types. |
| `errors.ts` | `KernelError` and its codes (`unsupported`, `invalid`, `locked`, `cancelled`, `conflict`, `not-found`, `failed`). |
| `index.ts` | `Kernel` and the public exports. Import the kernel through `index.ts`. |

## Rules

- **One way in**: every call to a provider goes through `Router.invoke`. Never hand out a provider so code can call it directly; the contract, schema, lease and run checks must not be skippable.
- **No vendors**: the kernel knows no Home Assistant, lab, serial daemon or module. A target is an id with names; anything vendor-specific lives in a provider under `src/server/providers/` or in a module.
- **Leases are checked, not owned**: the kernel asks the `LeaseAuthority` it is given; lock and queue policy lives in the service.
- **Runs**: every mutating call becomes a run with a final status, including failures and cancellations. A cancelled run aborts its provider's signal.
- **Errors**: raise `KernelError` with the right code; the gateways map codes to responses. Messages are Chinese, like every user-visible text.
- **No imports** from `src/server`, `src/shared`, `src/cli` or `src/ui`.

## Tests

`tests/kernel.spec.ts`. Every change to resolution, lease checks, runs or cancellation needs a test there. Its architecture test fails when a file in `src/kernel/` or `src/contracts/` imports the server or names a vendor or driver; fix the design, never the test.
