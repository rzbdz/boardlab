# boardd (`src/server/`)

The daemon behind every client. It owns the boards, slots, locks, queue and history, and it is the only process that touches hardware. Subdirectories have their own guides: [`modules/`](modules/AGENTS.md) and [`mcp/`](mcp/AGENTS.md).

## Files

| File | Role |
| --- | --- |
| `main.ts` | `startBoardd`: opens the database, wires local USB/serial enumeration and `fastboot` into `BoardService`, starts HTTP and the socket, syncs discoverable control slots and restores consoles. |
| `service.ts` | `BoardService`: the domain logic every transport calls (boards, slots, locks, queue, console, boot, scan, modules, updates). Throws `BoardError` with a code the transports map to a status. |
| `http.ts` | The HTTP API, the server-sent event streams, the static page, the Unix socket, uploads, and `/mcp` through `BoardMcpServer`. Access control lives here. |
| `frontends.ts` | The workbench frontends boardd offers (`GET /api/frontends`, the redirect of a version 1 page at the root) and the checks that their files stay inside the module's `ui/`. |
| `db.ts` | SQLite schema and migrations (`node:sqlite`), `transaction`. |
| `console.ts` | Driver-neutral `ConsoleBackend`, `ConsoleSession` and `ConsoleHello` contracts implemented by `console-backend` modules. |
| `slots.ts` | Generic module-owned slot parsing and `reset*` / `fastboot*` capability derivation (`slotCapabilities`). |
| `providers/` | Builtin kernel providers: `builtin.ts` adapts local `ConsoleBackend` and `fastboot` to `lab.console@1` and `lab.download@1`; `kernel.ts` exposes the registry and lease state read-only. |
| `hardware.ts` | Local host hardware access: USB and serial adapter enumeration from `sysfs`, and `fastboot` stage, flash and allow-listed commands. |
| `scan.ts` | The scan algorithm over an injected `ScanHardware`. |
| `updates.ts` | Self-update: running build versus checkout, stable and preview channels, upgrade and deploy. |
| `toml.ts` | TOML export. |

## Boundaries

- **Hardware**: boardd itself touches only `sysfs` USB/tty enumeration and `fastboot` on the local host. Power/reset control (`lab.power@1`), serial consoles (`console-backend`), firmware and scan probes (`lab.firmware@1`, `lab.scan@1`), and remote boards (`external-boards`) all live in out-of-process modules under `modules/`. Never open serial device nodes or call vendor controllers directly from core.
- **Injection**: `BoardService` receives every hardware and provider dependency through `ServiceOptions` (`hardware`, `console`, `providers`, `updateDriver`, clock, `sleep`, timings). Do not import real hardware drivers into `service.ts`; tests replace all of them with the fake bench.
- **Kernel**: calls that change hardware go through the kernel router (`Router.invoke`), so contract, schema, lease and run checks apply. Do not call a provider directly.
- **Modules**: core code never branches on a specific module id. Express capabilities generically through contracts, manifest capabilities (`console-backend`, `external-boards`), manifest UI schemas (`type: "password"`, `discover` actions, `files`), and slot ownership (`slots.module`).
- **Transports**: `http.ts`, `mcp/` and the CLI translate requests into `BoardService` calls and nothing more. Rules about boards belong in the service, so every transport gets them.

## Rules

- **Locks**: every operation that changes a board checks the caller's lease in the service, never in a transport. Reading status, output, logs and history needs no lock. Taking a lock by force is for people (`isPerson`) only, with a reason. The service takes holders only in their full form ([docs/identity.md](../../docs/identity.md)); `http.ts` normalizes `X-Boards-Holder` on the Unix socket and refuses an unknown prefix.
- **History**: every action on a board, every configuration change and every failure is recorded with `record()`, including who did it. A failure is recorded with its message, not swallowed.
- **Errors**: throw `BoardError` with the right code (`not-found`, `invalid`, `locked`, `forbidden`, `conflict`, `hardware`). Messages are Chinese, say what happened and what to do, and never contain credentials.
- **Secrets**: module configuration fields declared with `type: "password"` and module source tokens are write-only. They are stored in the database and never returned by an API, logged or put in history (`moduleConfig` reports only `secretsSet`).
- **Files**: the database and the socket are `0600`; uploaded files are written `0600` into the state directory.
- **HTTP**: listen on `127.0.0.1` plus the configured `--host` addresses only. Reject unknown `Host` headers and cross-site writes. Do not add an endpoint that bypasses these checks.
- **Restarts**: anything that restarts daemons or boardd (scan, console restore, deploy) first checks that no board is locked where the operation requires it, and says why when it refuses.
- **Database**: schema changes are additive migrations in `db.ts` that run on every start and keep existing databases working. Never require a manual migration step.

## Size

`service.ts` is far past any reasonable size. Do not add new subsystems to it: put a new capability in its own file (as `updates.ts`, `scan.ts` and `modules/firmware.ts` are) and keep the wiring in the service to a few lines. When you change an existing area of `service.ts` substantially, prefer moving that area out first, as a separate behaviour-preserving commit.
