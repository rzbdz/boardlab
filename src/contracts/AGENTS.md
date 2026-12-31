# Contracts (`src/contracts/`)

The capability contracts providers offer and clients ask for, and the schema check for their inputs. This is the bottom layer: nothing here imports any other part of the repository.

## Files

| File | Role |
| --- | --- |
| `index.ts` | The contract table (`lab.target@1`, `lab.lease@1`, `lab.run@1`, `lab.console@1`, `lab.power@1`, `lab.download@1`, `module.state@1`, `module.events@1`, `module.request-answer@1`): each method's description, whether it is `mutating` or `cancellable`, and its input schema. `contractFor` looks one up. |
| `version.ts` | `lab.<thing>@<major>[.<minor>]` parsing and compatibility: within one major version a consumer needing 1.2 may use a provider offering 1.4; across majors never. |
| `schema.ts` | The small JSON-schema subset the contracts use, and `validate`, which reports every error with its path. |

## Rules

- **No imports** from `src/kernel`, `src/server`, `src/shared` or anywhere else in the repository. Node built-ins only if ever needed.
- **Compatibility within a major version**: a change may only add optional input fields or new methods. Removing or renaming a method or field, making a field required, or changing what a method does needs a new major version (`@2`), with the old one kept until nothing uses it.
- **`mutating` is a safety property**: a method that changes a target's state or hardware must be `mutating: true`. The router then demands the target's lease and records a run; a provider cannot opt out. Never mark such a method non-mutating to make a call easier.
- **Every method has an input schema** with `additionalProperties: false`, so a misspelt argument is an error, not a silent default.
- **Keep the schema subset small**: no `$ref`, unions or conditionals. If a contract seems to need them, split the method instead.
- **Vendor-neutral**: contracts describe what can be done to a board, never how a particular controller, lab or module does it.

## Tests

`tests/kernel.spec.ts` covers parsing, compatibility, validation and the router's use of `mutating`. A new contract or method needs a test there.
