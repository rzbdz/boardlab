# boardd (`src/server/`)

The daemon behind every client. It owns the boards, slots, locks, queue and history, and it is the only process that touches hardware. Subdirectories have their own guides: [`modules/`](modules/AGENTS.md) and [`mcp/`](mcp/AGENTS.md).

## Files

| File | Role |
| --- | --- |
| `main.ts` | `startBoardd`: opens the database, wires the real drivers into `BoardService`, starts HTTP and the socket, restores consoles. The only place that knows the real hardware implementations. |
| `service.ts` | `BoardService`: the domain logic every transport calls (boards, locks, queue, console, boot, scan, labs, modules, updates). Throws `BoardError` with a code the transports map to a status. |
| `http.ts` | The HTTP API, the server-sent event streams, the static page, the Unix socket, uploads, and `/mcp` through `BoardMcpServer`. Access control lives here. |
| `db.ts` | SQLite schema and migrations (`node:sqlite`), `transaction`. |
| `providers/` | Kernel providers: `builtin.ts` adapts Home Assistant, scripts, labs and fastboot to the contracts; `kernel.ts` exposes the registry and lease state read-only. |
| `ha.ts` | Home Assistant client. |
| `hardware.ts` | Local hardware access: USB and serial adapters from sysfs, `fastboot` stage, flash and commands, the script runner. |
| `serial-mux.ts` | The built-in serial daemon client used when no console backend module is enabled. |
| `labs.ts`, `bmc.ts`, `firefly.ts` | Remote lab drivers (`LabDriver`) and the ssh jump-host helpers. |
| `scan.ts` | The scan algorithm over an injected `ScanHardware`. |
| `updates.ts` | Self-update: running build versus checkout, stable and preview channels, upgrade and deploy. |
| `toml.ts` | TOML export. |

## Boundaries

- **Hardware**: local boards are reached only through Home Assistant, the serial daemon (directly or through a console backend module), custom slot scripts and `fastboot`; remote boards only through their lab's API and jump host, or through a peer module. Never open device nodes or call other tools directly.
- **Injection**: `BoardService` receives every hardware dependency through `ServiceOptions` (Home Assistant, mux, USB, serial adapters, fastboot, scripts, clock, sleep, timings). Do not import a real driver into `service.ts`; tests replace all of them with the fake bench.
- **Kernel**: calls that change hardware go through the kernel router (`Router.invoke`), so contract, schema, lease and run checks apply. Do not call a provider directly.
- **Modules**: anything a module can provide (power control, consoles, firmware, scan probe, peers) comes through `modules/`. Do not add new behaviour for one specific module id to `service.ts`; extend the module protocol or manifest instead, generically.
- **Transports**: `http.ts`, `mcp/` and the CLI translate requests into `BoardService` calls and nothing more. Rules about boards belong in the service, so every transport gets them.

## Rules

- **Locks**: every operation that changes a board checks the caller's lease in the service, never in a transport. Reading status, output, logs and history needs no lock. Taking a lock by force is for `user:` holders only, with a reason.
- **History**: every action on a board, every configuration change and every failure is recorded with `record()`, including who did it. A failure is recorded with its message, not swallowed.
- **Errors**: throw `BoardError` with the right code (`not-found`, `invalid`, `locked`, `forbidden`, `conflict`, `hardware`). Messages are Chinese, say what happened and what to do, and never contain credentials.
- **Home Assistant**: one fresh connection per call. Retry only when the connection could not be opened; once connected, never send the call again, so one action never presses a button twice.
- **Secrets**: Home Assistant tokens, lab passwords and module source tokens are write-only. They are stored in the database and never returned by an API, logged or put in history.
- **Files**: the database and the socket are `0600`; uploaded files are written `0600` into the state directory.
- **HTTP**: listen on `127.0.0.1` plus the configured `--host` addresses only. Reject unknown `Host` headers and cross-site writes. Do not add an endpoint that bypasses these checks.
- **Restarts**: anything that restarts daemons or boardd (scan, console restore, deploy) first checks that no board is locked where the operation requires it, and says why when it refuses.
- **Database**: schema changes are additive migrations in `db.ts` that run on every start and keep existing databases working. Never require a manual migration step.

## Size

`service.ts` is far past any reasonable size. Do not add new subsystems to it: put a new capability in its own file (as `updates.ts`, `scan.ts` and `modules/firmware.ts` are) and keep the wiring in the service to a few lines. When you change an existing area of `service.ts` substantially, prefer moving that area out first, as a separate behaviour-preserving commit.
