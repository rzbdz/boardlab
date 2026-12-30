# Modules (`src/server/modules/`)

Most hardware integrations are modules: separate processes boardd starts, talks to over JSON-RPC 2.0 on stdin and stdout, and stops. The official modules (Home Assistant and custom-slot power control, the serial console, boot firmware, the scan, peer sharing) live in the upstream `boardlab-hub` repository, not here. This directory is the host side only.

## Files

| File | Role |
| --- | --- |
| `types.ts` | The manifest and wire types: `ModuleManifest`, UI declarations (`navTabs`, `consoleView`, `files`, `fields`, `actions`), MCP tool declarations. |
| `manager.ts` | `ModuleManager`: loading, enabling, exclusive groups, configuration, files, install and uninstall, bridges, notifications. |
| `process-provider.ts` | `ProcessProvider`: spawns a module's `entry`, frames JSON-RPC, exposes it as a kernel provider, custom actions and MCP tool calls. |
| `restart.ts` | `RestartScheduler`: restarts a module that subscribed to events after its process ended unexpectedly, with growing delays; disable, uninstall, reload, a new provider and shutdown cancel it. |
| `console-bridge.ts` | `ConsoleBackendBridge`: talks to a `console-backend` module over its IPC socket (start and stop serial daemons, open consoles, gates). |
| `external-bridge.ts` | `ExternalBoardBridge`: boards a module contributes (`external-boards`, e.g. peers), their leases and events. |
| `marketplace.ts` | `ModuleMarketplace`: module sources (registries), sync, the cached market, package download, sha256 check and staging; the built-in official source and its URL migrations. |
| `firmware.ts` | Named firmware (`fsbl`, `u-boot-opensbi`, `minor-board-info`) resolved from enabled modules' declared files. |
| `state-store.ts` | `ModuleStateStore`: the `module.state@1` records in the `module_state` table, key checks and `MODULE_STATE_LIMITS`. |
| `events.ts` | `module.events@1`: the core event types a module may subscribe to and the `$/moduleEvent` envelope. |
| `console-protocol.ts` | Parses the events of console backends (`boardlab.console-backend/1`): online aliases and `hello`, `history`, `output`, `closed`. |
| `external-protocol.ts` | Turns the board list an external-boards module sends into complete boards; fills in missing fields and skips what cannot be repaired. |

## Protocol

- boardd runs the manifest's `entry` in the module directory with `BOARDS_SOCKET`, `BOARDS_STATE_DIR`, `BOARDS_MODULE_DATA_DIR` and `BOARDS_MODULE_CONFIG` (JSON) in the environment.
- Requests to the module: `<contract>/<method>` for kernel contract calls, `action/<id>` for UI actions, `mcp/call` for the module's MCP tools. boardd forwards an action only when the module declares its id in `ui.actions` or published it with `$/uiActions` (either list counts); any other id is refused with a bad request (`模块 <id> 未声明操作：<action>`) before the module is started or called, and is not written to the history.
- Module events: a module declaring `module.events@1` subscribes by sending `$/subscribeEvents` with core event types. boardd subscribes it to the types it knows and leaves out the others; the `$/moduleEventSubscription` acknowledgement lists exactly the accepted types (none for a request that is not an array of strings or has no known type, which also ends the subscription). boardd then sends matching `$/moduleEvent` notifications with a typed envelope. Delivery is bounded and best-effort with no replay; a module process subscribes again after it starts or reconnects.
- Module state: a module declaring `module.state@1` in `contracts` keeps small JSON records in boardd's database by sending JSON-RPC requests (with an `id`) on stdout: `module.state@1/get`, `module.state@1/put` and `module.state@1/delete`, with the arguments in `params.input` (`{ key }`, `{ key, value, secret? }`, `{ key }`). boardd answers `{ value, present, secret }` (`value` is `null` when the key is absent), `{ ok: true }` and `{ deleted }`, or a JSON-RPC error with a Chinese message. A key starts with a letter or digit, uses only letters, digits and `_ . : / -`, and is at most 128 characters; the limits are `MODULE_STATE_LIMITS` in `state-store.ts` (64 records, 64 KiB per record and 512 KiB per module, counted on the JSON text). Records are scoped to the calling module's id, which boardd takes from the process, not from the request, so a module never sees another module's records. Only an enabled module can call it. Records survive restarts, updates and disabling, and are deleted when the module is uninstalled. `secret: true` marks a record that must only ever go back to its own module: boardd shows no state value, secret or not, in any HTTP route, MCP tool, page, export, log or history entry, and its error messages never contain a key or a value; a module must not echo a secret in its own action results, tools or logs either. The value is stored as plain JSON in the database (mode `0600`), not encrypted; a later `put` without `secret` clears the marker.
- Notifications to the module: `$/configChanged` when its settings change.
- Notifications from the module: `$/ipcReady` (its IPC socket, for console backends and external boards), `$/uiActions` (actions to show), `$/mcpTools` (tools to expose).
- External boards: a module with the `external-boards` capability serves `GET /boards` as `{ "boards": [Board, ...] }` on its IPC socket (fields in the header of `external-protocol.ts`). Each entry becomes a complete `Board`: missing optional fields get neutral values, a `remote` flag or permission not sent as `true` is `false`, boardd sets `moduleId` and `source`, and unknown fields pass through. An entry without a name, with a repeated name, or with `chips`, `waiters`, `lease` or `remote` of the wrong shape is skipped; a bad chip or waiter is skipped on its own. A response that is not a board list leaves the previous boards in place. Skipped entries are logged once each time the list of them changes.
- The console-backend event schema is identified as `boardlab.console-backend/1` in `console-protocol.ts`. Events use `hello`, `history`, `output` with canonical `dataBase64`, and `closed`; unknown events and malformed payloads are ignored, and in `online` only the malformed aliases are. Plain-string output is not accepted by the current schema. The host does not send an unvalidated version header, so compatibility is determined by the event parser and future protocol versions must add an explicit negotiation rule.
- A module that crashes is started again on the next call. A module that subscribed to events is also started again by boardd itself (`restart.ts`): after 1 s, doubling up to 60 s, and back to 1 s once a process stayed up for 60 s, until it ends its subscription, is disabled, uninstalled or reloaded, or boardd stops. A command that cannot be started fails the pending calls at once and is tried again on the next call. On shutdown boardd sends SIGTERM to every module at once, SIGKILL after 2 s, and waits until all have exited. A failed write fails only that request, notifications are best effort, and nothing is resent. A module never receives lease tokens; boardd checks leases before it calls a module.

Extend the protocol generically: a new notification or field must make sense for any module, be declared in `types.ts`, and be ignored safely by older modules.

## Rules

- **No module-specific code.** Core code must never branch on a module id (outside one-time historical database migrations in `src/server/db.ts`). Express behaviour through contracts (`lab.power@1`, `lab.firmware@1`, `lab.scan@1`), capabilities (`console-backend`, `external-boards`), or manifest UI declarations (`type: "password"`, `discover` actions, `files`).
- **Control slots & secrets.** Slots belong to a `lab.power@1` module (`slots.module`) with a string `config` map (`reset*` keys enable reset; `fastboot*` keys enable download mode). Any `lab.power@1` module action returning a `slots` array automatically upserts that module's slots; modules without a `discover` action get the manual slot editor. Any manifest field with `type: "password"` is redacted as write-only (`secretsSet`).
- **Exclusive groups.** Modules declaring the `console-backend` capability exclude each other, and so do modules with the same `exclusiveGroup`. Enabling one disables the others in its groups; everything else may run together.
- **Installs.** A module comes from a registry (`registry`), a linked local directory (`local-link`, for development), a copied directory or package (`local-copy`), or the legacy modules directory (`legacy`, `BOARDS_MODULES_DIR`). A registry package is checked against its sha256 before it is unpacked; a failed check aborts the install.
- **Sources.** The built-in official source cannot be edited or removed. When its default address changes, add the old address to the migration list so existing databases follow without user action. Source tokens are write-only.
- **Firmware.** Firmware comes only from modules: a module of category `firmware`, or declaring a `lab.firmware@` or `lab.scan@` contract, lists its files in `ui.files` (with an optional `soc`). A disabled module's files are neither listed nor used. The repository ships no firmware.
- **Module data.** Each module keeps its data under `BOARDS_MODULE_DATA_DIR`. Uploaded replacement files are stored there and can be restored to the module's default.
- **Upstream.** A change an official module needs goes to `boardlab-hub`. Never edit an installed module in a state directory.

## Size

`manager.ts` is too large already. Put new responsibilities (a new kind of bridge, a new install path, file handling) in their own file in this directory and call them from the manager.

## Tests

`tests/modules.spec.ts` covers loading, exclusive groups, installs, sources and migrations, files and firmware; `tests/remote-peer.spec.ts` covers external boards through the peer module; `tests/module-state.spec.ts` covers module state, its limits and that secrets stay out of boardd's answers. Tests use temporary hubs (`tests/helpers/hub.ts`) and the fake bench; only the test that syncs the official source needs the network.
