# Shared (`src/shared/`)

Code and types used on both sides of boardd's API: by the server, the CLI, the web page and external programs (published as `boardlab/client` and `boardlab/types`).

## Files

| File | Role |
| --- | --- |
| `types.ts` | The API's types: boards, slots, leases, history, scans, modules, updates. The single source of truth for what crosses the wire. |
| `client.ts` | `BoardsClient`: the typed client over boardd's Unix socket, used by the CLI and other local programs. Node only. |
| `semver.ts` | Version comparison shared by updates and modules. |
| `market.ts` | Which market offer a module follows: the newest offer, the one an installed module updates from, and whether that is an update. boardd's list of updates and the web page both use it. |
| `holder.ts` | Holders ([docs/identity.md](../../docs/identity.md)): parse, build, normalize at entry points, `isPerson`, and how the page and the CLI describe them. The only place that knows their format. |

## Rules

- `types.ts` has no runtime code and imports nothing, so the web page can use it. `holder.ts`, `semver.ts` and `market.ts` are pure code without Node imports, for the same reason. `client.ts` may import types (`import type`) from `src/kernel/`; nothing here imports `src/server/` or `node:sqlite`.
- These are public interfaces. Add fields rather than renaming or removing them; when a removal is unavoidable, change every user in the same commit and say so in the commit message.
- The server builds API responses that match these types; do not define a second copy of a wire type in the server, CLI or UI.
- `client.ts` maps HTTP errors to `BoardsApiError` with the server's message and code, so callers can show the Chinese message as it is.
