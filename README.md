# BoardLab

**English** | [简体中文](README.zh-CN.md)

BoardLab is a shared hardware lab platform for physical development boards. It coordinates human engineers and AI coding agents through a single set of board leases, FIFO queues, hardware-gated serial consoles, RAM-boot pipelines, and audit logs—preventing concurrent resets, interleaved UART input, or untracked flashing on shared bench hardware.

BoardLab consists of four components:

- **`boardd`**: the daemon that manages board inventory, leases, queues, out-of-process modules, and operation history in SQLite;
- **`boards`**: the command-line client (and TypeScript client library `boardlab/client`);
- **Web UI**: a real-time interface served by `boardd` for board control, embedded serial consoles, lease-folded history, hardware discovery, and module management;
- **MCP Server & Agent Skill**: a built-in Model Context Protocol server (`stdio` and Streamable HTTP) with session-scoped lease management, paired with a [Claude Code skill](skills/boards/SKILL.md).

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Usage](#usage)
  - [Web Interface](#web-interface)
  - [Command-Line Interface](#command-line-interface)
  - [AI Agents and MCP](#ai-agents-and-mcp)
- [Core Concepts](#core-concepts)
  - [Slots, Boards, and Chips](#slots-boards-and-chips)
  - [Leases, Queue, and Preemption](#leases-queue-and-preemption)
  - [Serial Console Input Gate](#serial-console-input-gate)
  - [RAM Boot and Module Firmware](#ram-boot-and-module-firmware)
  - [One-Click Hardware Scan](#one-click-hardware-scan)
  - [Manual Control Slots](#manual-control-slots)
- [Module System](#module-system)
- [Remote Boards](#remote-boards)
- [Configuration](#configuration)
- [Updating](#updating)
- [Security Model](#security-model)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Features

- **Unified leases and FIFO queue** — One lock per board shared across the Web UI, CLI, and MCP agents. When a board is busy, callers can join a first-come, first-served queue; releasing the lock hands it automatically to the next waiter.
- **Gated serial consoles** — Live console output and scrollback history are readable by everyone at any time, while UART input is gated by the active `console-backend` module exclusively to the active lease holder.
- **RAM boot and fastboot workflows** — Reset boards, enter boot ROM / `fastboot` download mode, sequentially stage and boot multi-stage images (`FSBL`, `U-Boot/OpenSBI`, kernel FIT) directly in RAM with SHA-256 verification, or flash partitions.
- **Non-destructive board discovery** — One-click slot scanning correlates UART adapters and USB download ports via isolated double-probing, identifies K3 board models in RAM, and presents changes as reviewable proposals.
- **Out-of-process module ecosystem** — Power control (`lab.power@1`), serial console backends (`console-backend`), default bootloaders (`lab.firmware@1`), scanning tools (`lab.scan@1`), and peer sharing (`external-boards`) all run as isolated JSON-RPC 2.0 modules installed from registries or linked locally, with zero vendor drivers baked into core.
- **Peer-to-peer federation** — Share boards across multiple BoardLab instances under the exact same lease rules, console streams, and commands as local USB hardware.
- **Native AI agent integration** — Built-in MCP server (`boards mcp` over `stdio` and `/mcp` over Streamable HTTP) with automatic lease token custody, automatic lock cleanup on session disconnect, dynamic module tools (`mod_*`), and strict non-human identity boundaries.
- **Lock-safe self-update** — Built-in `stable` (release tags) and `preview` (`main`) update channels that refuse to restart `boardd` while any board is locked or a scan is running.

## Architecture

```text
  Web UI ─────────┐
  boards CLI ─────┼──► boardd ──┬──► Modules (JSON-RPC) ──► Power control (lab.power@1: Home Assistant, scripts, …)
  MCP Agents ─────┘   (SQLite,  │                           Console backends (console-backend: gated UART daemons)
                       leases,  │                           Firmware & scan probes (lab.firmware@1, lab.scan@1)
                       queue,   │                           Peer federation (external-boards: remote-peer)
                       history) └──► Local sysfs & fastboot ► USB/tty enumeration & USB download ports
```

`boardd` is the vendor-neutral coordination kernel. On the local host it touches only `sysfs` USB/tty enumeration and `fastboot`; all power control, serial console daemons, boot/probe firmware, and remote peer sharing run in out-of-process modules. Every state-changing operation passes through `boardd`, where it is authorized against the active board lease and recorded in the audit log.

## Requirements

- **Operating System**: Linux (uses `/dev/serial/by-path` and `sysfs` USB topology for deterministic port binding)
- **Runtime**: Node.js `>= 24` and `pnpm` `11`
- **Host Tools**: `fastboot` (Android Platform Tools) available on `PATH`
- **Local Bench Hardware** *(optional when connecting only to remote peers)*:
  - A power/reset controller driven by an installed `lab.power@1` module (such as Home Assistant or per-slot scripts; see [Manual Control Slots](#manual-control-slots))
  - USB-to-UART adapters connected to target boards, managed by an installed `console-backend` module (such as `console-serial-mux`, which reuses `serial-mux` from `PATH` or provisions it in an isolated user-space virtualenv)

## Quick Start

### 1. Build and start `boardd`

```sh
pnpm install
pnpm run build

# Put the CLI on your PATH (ensure ~/.local/bin is in PATH)
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/cli.js" ~/.local/bin/boards

# Start the daemon (defaults to http://127.0.0.1:38127/)
boards serve
```

### 2. Configure modules and discover boards

Open `http://127.0.0.1:38127/` in a browser:

1. Go to **Modules** (`模块`) and install or enable the modules for your bench—typically `console-serial-mux`, `control-home-assistant` (or `control-custom-slots`), `firmware-default`, and `tools-scan`.
2. Click your installed power control module card under **Modules** to configure it (for example, enter your Home Assistant URL and token and run **Discover Slots**, or define script slots in `control-custom-slots`).
3. Go to **Scan** (`扫描`) to probe your slots, review the discovered board proposals, and register them.

You can also install modules, register manual slots, and run discovery from the CLI:

```sh
boards module market --refresh
boards module install console-serial-mux --source official
boards module install control-custom-slots --source official
boards slot set 1 --module control-custom-slots --reset-script ./reset.sh
boards scan --yes
boards proposals apply --all
boards list
```

<details>
<summary>Running <code>boardd</code> persistently with <code>systemd --user</code></summary>

Create `~/.config/systemd/user/boardd.service` (adjust paths to match your checkout and Node installation):

```ini
[Unit]
Description=BoardLab Daemon (boardd)
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/boardlab
ExecStart=/usr/bin/env node /path/to/boardlab/dist/cli.js serve
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

Enable and start the service:

```sh
systemctl --user daemon-reload
systemctl --user enable --now boardd.service
```

</details>

#### A second instance on the same host

To run a separate BoardLab next to the regular one, for example for another set of boards, give the second `boardd` its own `--port` and `--state-dir`. Slots, locks, modules and history live in the state directory, so the two instances share none of them. They also do not know each other's locks: register a board, its serial ports and its control slot in one instance only.

Example `~/.config/systemd/user/boardd-second.service`, published at `https://lab.example/second/`:

```ini
[Unit]
Description=BoardLab Daemon (boardd, second instance)
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/boardlab
ExecStart=/usr/bin/env node /path/to/boardlab/dist/cli.js serve --port 38128 --state-dir %h/.local/state/boardlab-second --origin https://lab.example --base-path /second
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

Leave out `--origin` and `--base-path` when no reverse proxy is involved. Otherwise set up the proxy as described in [Behind a reverse proxy](#behind-a-reverse-proxy), with this instance's port and path.

The CLI reaches this instance through its state directory: `boards list --state-dir ~/.local/state/boardlab-second`.

## Usage

### Web Interface

`boardd` serves the Web UI at `http://127.0.0.1:38127/`:

- **Boards** — Displays local slots, federated peer tabs, and empty slots in grouped lists. Clicking a board opens a right-hand detail sheet (`Overview`, `Console`, `Logs`, `Connections`) to acquire or queue for the lock, reset, enter download mode, upload images for RAM boot or `fastboot` flashing, and use the live gated serial console. Boards with online serial access use the built-in live console when no enabled module supplies a console view. The Logs tab shows searchable recent serial output.
- **History** — Folds operations by board lease (from lock acquisition to release, summarizing resets, RAM boots, flashes, and serial inputs underneath) alongside standalone configuration, module, and scan events. Combine search with record type, board, actor, and failure filters, and load earlier records when needed.
- **Navigation** — The header links to each section. On narrow screens the links get their own row, and any that do not fit appear under **更多**. Hash links support bookmarks and browser Back and Forward.
- **Module Views** — Active modules can contribute dedicated navigation views, including the multi-board **Console** workbench (`console-serial-mux`), **Scan** (`tools-scan`), and **Remote Peer** federation (`remote-peer`).
- **Modules** — Manage installed modules, search installed modules and the market by name, description, or contract, browse and sync multi-source registries, link local module directories, and configure per-module settings, custom script slots, or replaceable firmware files.
- **Settings** — Switch between `stable` and `preview` BoardLab update channels, perform lock-safe upgrades, and configure scheduled module-source synchronization. BoardLab update checks and manual module-source sync have separate controls and report their results independently.
- **Identity & Theme** — Use the top-right user menu to set your display name (used to attribute locks and queue entries in that browser) and switch between light, dark, or system appearance.
- **Pending Module Requests** — When an enabled module declares `module.request-answer@1` and creates a request, a banner at the top of the page shows who asks (the agent whose call to the module asked, or the module itself), the prompt and the choices. The two requests that expire first are shown, the rest behind a button, and a long prompt is cut to a few lines with 展开. A person answers with a choice or free text, or cancels the request; agents cannot answer.

### Command-Line Interface

| Command | Description |
| --- | --- |
| `boards list` / `boards show <board>` | List boards, chips, slots, and active locks; inspect board details and recent operations |
| `boards lock <board> --for <purpose> [--wait]` | Acquire a board lock; `--wait` queues until the lock is granted |
| `boards queue <board> --for <purpose>` | Join the FIFO wait queue and receive the lock automatically when your turn arrives |
| `boards unqueue <board>` / `boards unlock <board>` | Leave the wait queue; release an active lock |
| `boards steal <board> --reason <reason>` | Force-acquire a lock held by someone else *(human users only; audited)* |
| `boards reset <board>` / `boards fastboot <board>` | Pulse reset or restart the board into boot ROM / `fastboot` download mode |
| `boards fastboot <board>[.<die>] <subcmd>` | Run `status`, `getvar <var>`, `erase <part>`, or `reboot [bootloader]` |
| `boards console <board>[.<die>]` | Stream live serial output (read-only; `Ctrl-C` to exit) |
| `boards send <board>[.<die>] <text> [--wait <regex>]` | Send input to the serial console and optionally wait for matching output |
| `boards log <board>[.<die>] [--lines N]` | Print recent serial console backlog |
| `boards firmware` / `boards stage <board>[.<die>] <name>` | List the firmware enabled modules provide; stage one image into RAM |
| `boards boot <board>[.<die>] <firmware\|file>...` | Sequentially load boot images into RAM and execute without writing flash |
| `boards flash <board>[.<die>] <partition> <file> [--reboot]` | Flash a partition via `fastboot` (works identically for local and remote boards) |
| `boards slot set <n> --module <id> [...]` | Create or update a module-owned control slot (`boards slot remove <n>` to delete) |
| `boards scan` / `boards proposals [apply\|reject]` | Probe slots to discover boards; review, apply, or reject proposed inventory changes |
| `boards module <subcmd>` | `list`, `sources`, `market`, `install`, `link`, `import`, `reload`, or `uninstall` modules |
| `boards requests [list]` | List pending module requests waiting for a person to answer |
| `boards requests answer <id> [answer] [--choice <n\|label>]` / `boards requests cancel <id>` | Answer or cancel a pending module request *(human users only)* |
| `boards updates [--check]` / `boards upgrade` | Check for BoardLab and module updates; upgrade `boardd` when all boards are unlocked |
| `boards mcp` / `boards mcp config` | Start the MCP `stdio` server bridge; print ready-to-use MCP client configurations |
| `boards remove <board>` / `boards export` | Remove a registered board; export current board inventory as TOML |
| `boards serve` | Run the `boardd` daemon |

Run `boards help` for full flag details. Pass `--json` to any command for machine-readable output.

### AI Agents and MCP

`boardd` includes a native Model Context Protocol (MCP) server supporting both `stdio` and Streamable HTTP transports. Print client configuration snippets with:

```sh
boards mcp config
```

- **`stdio` transport**: `boards mcp` (one lightweight bridge process per agent session, talking to `boardd` over the local Unix socket).
- **Streamable HTTP transport**: `http://127.0.0.1:38127/mcp`.

Key agent behaviors and safety guarantees (see [src/server/mcp/AGENTS.md](src/server/mcp/AGENTS.md)):

- **Dynamic tools and resources** — Exposes built-in `board_*` and `boardlab_*` tools, dynamic `mod_*` tools registered by enabled modules, and read-only resources (`boardlab://state`, `boardlab://updates`, `boardlab://firmware`, `boardlab://boards/{name}/log`).
- **Non-human identity enforcement** — MCP sessions always act as an agent, `agent:<owner>:<client>/<session>`, never as a person: a requested `user:*` holder is replaced by a generated agent holder, and `boards mcp --as user:*` is refused. Human-only operations such as `steal` are inaccessible over MCP.
- **Automatic lease custody and cleanup** — Lease tokens are stored inside the MCP session context so tool calls require no manual token passing. When a session disconnects, is deleted, or expires, `boardd` automatically releases its locks and withdraws its queue entries.
- **Bounded waiting** — Calling `board_lock` with `wait: true` waits up to one hour before timing out and leaving the queue cleanly.

For Claude Code, link the bundled workflow skill so the agent follows lab etiquette automatically:

```sh
mkdir -p ~/.claude/skills
ln -sf "$PWD/skills/boards" ~/.claude/skills/boards
```

## Core Concepts

### Slots, Boards, and Chips

- **Slot** — One controllable power/reset channel owned by an enabled `lab.power@1` control module (`slot.module`), storing a string key-value configuration (`slot.config`). Keys starting with `reset` enable reset; keys starting with `fastboot` enable download mode. Modules with a `discover` action (such as `control-home-assistant`) populate their slots automatically; modules without `discover` use [Manual Control Slots](#manual-control-slots).
- **Board** — Occupies a single slot and contains one or more chips (dies). Locks apply to the entire board because resetting a slot resets every chip on it.
- **Chip (`die`)** — Each chip has its own UART and optionally its own USB download port path (e.g., `3-2.3`). Multi-chip boards address individual dies as `<board>.<die>` (such as `evb.die0`). Serial ports are bound by `/dev/serial/by-path/...` rather than `by-id` so adapters without unique USB serial numbers remain distinct. Espressif USB-UART ports belonging to reset controllers are automatically skipped during scans.

Boards enter the SQLite inventory (`chmod 600`) only through confirmed scan proposals or explicit registration—never from implicit legacy files—and can be exported to TOML via `boards export`.

### Leases, Queue, and Preemption

| Operation | Requires Lease |
| --- | --- |
| Viewing board state, streaming console output, reading backlog and audit history | No |
| Sending UART input, resetting, entering download mode, RAM booting, flashing | Yes |

- **Holders** — a person is `user:<name>`, an agent is `agent:<owner>:<client>/<session>`; holders from another BoardLab host end in `@<origin>`. Callers may leave the owner out (`agent:codex/s1`); the old spellings `claude:<id>`, `codex:<id>`, `mcp:<id>`, `dsh:<id>` and `workspace:<id>` still work and mean `agent:<owner>:claude/<id>` and so on. See [docs/identity.md](docs/identity.md).
- **No arbitrary expiry** — Leases do not expire on a wall-clock timer; a holder keeps the board until releasing it (or, for MCP sessions, until the session ends) or until a human preempts it.
- **Cryptographic lease tokens** — Acquiring a lock issues an opaque token stored only as a SHA-256 hash. Automated CLI callers authenticate writes with this token; re-locking rotates the token and invalidates prior ones.
- **FIFO queue** — Callers can queue on a locked board (`boards queue` or `boards lock --wait`). When unlocked, `boardd` transfers the lease to the head of the queue and notifies the recipient.
- **Human-only preemption** — Only `user:*` identities may force-take a lock (`boards steal <board> --reason <text>`). Preemption requires an explicit reason, records an audit event, notifies the previous holder, and preserves existing queue order.
- **Crash persistence** — Active leases and queues live in SQLite and survive `boardd` restarts.

### Serial Console Input Gate

When a board is locked, `boardd` instructs the active `console-backend` module to enable the input gate on every UART belonging to that board:

- Read-only console streaming and log inspection remain open to everyone.
- Input sent through `boardd` (Web UI console, `boards send`, MCP `board_send`) injects the holder's gate token transparently.
- Direct serial daemon clients must pass the gate token printed by `boards lock`; unauthenticated keystrokes are dropped with a lock holder notice.
- When unlocked, the input gate is open. If the active console backend does not support input gates, locking still succeeds, but the board surfaces an explicit warning and logs it in history. `boardd` re-applies active gates automatically after daemon or console backend restarts.

### RAM Boot and Module Firmware

`boards boot <board>[.<die>] <file>...` loads a sequence of boot payloads into RAM through the chip's USB download port:

1. Place the board into download mode first (`boards fastboot <board>`).
2. For each image—typically `FSBL`, `U-Boot/OpenSBI`, and a kernel FIT (`Image.itb`)—`boardd` computes its SHA-256, runs `fastboot stage` followed by `fastboot continue`, and waits for the USB download port to re-enumerate before staging the next payload.
3. Each argument can be an absolute file path or the name of a firmware image provided by an enabled module. When enabled firmware modules provide unambiguous `fsbl` and `u-boot-opensbi` images for the board's SoC, passing only a kernel image automatically prepends both stages.

RAM boot never writes to non-volatile flash or alters persistent board environment.

The repository ships no firmware. Named images come from enabled modules, which declare them as module files; a disabled module's images are neither listed nor used:

| Firmware Name | Module | Purpose |
| --- | --- | --- |
| `minor-board-info` | `tools-scan` | Probe payload loaded into RAM during one-click scans to read K3 board model metadata |
| `fsbl`, `u-boot-opensbi` | `firmware-default` | First- and second-stage bootloaders for RAM-booting custom kernels |

Each image can be replaced from the module's page under **Modules** and restored to the module's default.

### One-Click Hardware Scan

Scanning automatically maps physical UARTs and USB download ports to controller slots:

1. **Preconditions** — Requires explicit confirmation, an enabled `lab.scan@1` module, and an enabled `console-backend` module, and refuses to start if *any* board holds a lock. Once started, `boardd` locks all slots in the scan range and spawns clean temporary console listeners per physical USB serial path.
2. **Double-probe correlation** — For each slot, `boardd` triggers download mode twice. Because boot ROMs print their banner once per entry and stay silent afterward, already-probed boards do not pollute subsequent slots. Serial ports responding on both probes—and any newly enumerated USB download device—are assigned to that slot.
3. **Model identification** — For K3 boot ROM devices (`361c:1001`), `boardd` stages `minor-board-info` into RAM and parses the board model from UART output. Reset-only custom slots are probed with two resets instead (waiting for console quiescence beforehand) and prompt for a board name when applied.
4. **Proposals and recovery** — Every touched slot is reset back to normal boot at the end. Discovered changes (new board, replaced board, moved port) are saved with raw serial/USB evidence as proposals, taking effect only when confirmed. Scanning never flashes or modifies persistent storage.

### Manual Control Slots

Any enabled `lab.power@1` module that does not use automatic `discover` (for example `control-custom-slots` for smart plugs, PDU outlets, or local GPIO scripts) exposes a manual slot editor in its module sheet under **Modules**, and can also be configured via CLI:

```sh
boards slot set 10 \
  --module control-custom-slots \
  --reset-script ./scripts/plug-cycle.sh \
  --fastboot-script ./scripts/enter-fastboot.sh \
  --label "bench-plug-1"

# Arbitrary module config keys are also supported:
boards slot set 11 --module my-power-mod --config resetOutlet=pdu-3 --config-file fastbootCmd=./fb.txt

boards slot remove 10
```

- A slot's capabilities follow its `config` keys generically: any non-empty `reset*` key enables `reset`, and any non-empty `fastboot*` key enables `fastboot` (slots without a `fastboot*` key are reset-only).
- When using `control-custom-slots`, scripts run as the `boardd` OS user (honoring `#!` shebangs, defaulting to `bash`) with `BOARDS_SLOT`, `BOARDS_ACTION` (`reset` or `fastboot`), and `BOARDS_BOARD` in the environment, and time out after 2 minutes.

## Module System

Hardware integrations and optional workbenches run as out-of-process modules supervised by `boardd` over stdin/stdout JSON-RPC 2.0. Modules can be installed from remote registries, imported from `.tgz` archives, or symlinked from a local checkout during development.

| Category | Role & Official Modules (`boardlab-hub`) |
| --- | --- |
| `console` | Serial console backends and web terminals (`console-serial-mux`) |
| `control` | Power, reset, and download-mode providers (`control-home-assistant`, `control-custom-slots`) |
| `firmware` | Default RAM-boot bootloader packs with UI file replacement (`firmware-default`) |
| `tools` | Hardware discovery and workbench utilities (`tools-scan`) |
| `remote` | Peer-to-peer board federation across BoardLab nodes (`remote-peer`) |

Modules can declare configuration schemas, replaceable asset files, custom actions, top navigation tabs, board console views, and dynamic MCP tools (`mod_*`). Modules claiming the `console-backend` capability or sharing the same `exclusiveGroup` are mutually exclusive; all other modules can run concurrently.

A module's sidebar page learns the theme, the viewing user and the deployment base path from the host; see [Module host context](docs/modules.md).

```sh
boards module market --refresh
boards module install console-serial-mux --source official
boards module link /path/to/my-module
```

## Remote Boards

Install and enable an `external-boards` module—such as the official `remote-peer` module—to federate multiple BoardLab instances peer-to-peer. A node can selectively export local slots with per-token permissions and mount remote peer boards into its own inventory, forwarding lease checks, FIFO queuing, live console streams, fastboot flashing, and RAM-boot operations end to end under the exact same CLI, Web UI, and MCP tools as local boards.

## Configuration

| CLI Flag | Environment Variable | Default | Description |
| --- | --- | --- | --- |
| `--state-dir <dir>` | `BOARDS_STATE_DIR` | `~/.local/state/troy-boards` | Directory for SQLite database, Unix socket, module data, and installed modules |
| `--port <port>` | — | `38127` | HTTP port for Web UI, REST API, and `/mcp` |
| `--host <addr,...>` | `BOARDS_HOSTS` | *(loopback only)* | Additional bind addresses besides `127.0.0.1` (e.g., a Tailscale IP) |
| `--origin <url>` | — | — | Public origin of a reverse proxy in front of `boardd` (e.g., `https://lab.example`); its host is accepted in `Host` and `Origin` headers. Puts `/mcp` behind `BOARDS_MCP_TOKEN` on every HTTP listener |
| `--base-path <path>` | — | *(none)* | URL prefix the reverse proxy serves BoardLab under (e.g., `/lab`); `/` means none. Puts `/mcp` behind `BOARDS_MCP_TOKEN` on every HTTP listener |
| `--frontend <module id>` | — | *(built-in page)* | Page served at `/`: the frontend of an enabled module instead of the built-in page; `?frontend=<id>` picks another one per visit |
| `--as <holder>` | `BOARDS_HOLDER` | `user:$USER` | Caller identity for CLI commands, such as `agent:codex/s1` (owner defaults to `$USER`); `boards mcp` derives agent identity separately |
| — | `BOARDS_MCP_TOKEN` | — | Required Bearer token to expose `/mcp` on non-loopback `--host` interfaces, and on every HTTP listener when `--origin` or `--base-path` is set |
| — | `BOARDS_MODULES_DIR` | — | Local module tree (e.g., a `boardlab-hub` checkout) loaded directly and used as offline registry fallback |
| — | `BOARDS_OFFICIAL_REGISTRY_URL` | *(official hub)* | Override URL for the built-in `official` module registry source |

### Behind a reverse proxy

`--origin` and `--base-path` let a reverse proxy on the same machine publish BoardLab, for example at `https://lab.example/lab/`:

```sh
BOARDS_MCP_TOKEN=<token> boards serve --origin https://lab.example --base-path /lab
```

```nginx
location /lab/ {
    proxy_pass http://127.0.0.1:38127;   # no URI part: the /lab prefix is passed on unchanged
    proxy_http_version 1.1;
    proxy_set_header Connection '';
    proxy_buffering off;                 # keeps server-sent events (/api/events, consoles, /mcp) streaming
    proxy_read_timeout 1h;
}
```

- The page has no login of its own: everyone who reaches it acts as the user running `boardd`. The proxy must restrict access (authentication, client certificates or a private network).
- Every request arrives from the proxy on loopback, often with `Host` rewritten, so `boardd` cannot tell an outside request from a local one. With `--origin` or `--base-path` set, `/mcp` therefore requires `BOARDS_MCP_TOKEN` on every HTTP listener (and answers `404` without it). Local agents keep using `boards mcp` (stdio over the Unix socket), which needs no token.
- `boards mcp config --base-path /lab` prints the HTTP client address with the prefix.

## Updating

BoardLab tracks updates on two channels, configurable under **Settings** or via CLI:

- **`stable`** — Follows semantic version release tags (`vX.Y.Z`).
- **`preview`** — Follows the latest commits on `main`.

```sh
boards updates --check
boards upgrade --channel preview
```

Upgrading checks out the target tag or `main`, runs `pnpm install --frozen-lockfile` and `pnpm run build`, and, when `boardd` runs under `systemd`, ends it so the service manager starts the new build (the unit needs `Restart=always`). `boardd` refuses to upgrade while any board is locked or a scan is running, and leaves a finished build waiting for a manual restart if the lab became busy during the build. `boards updates` also lists newer versions of installed modules; install them with `boards module install`.

See [Updating, backup and rollback](docs/migration.md) for backing up the state directory, checking that the lab is idle, rolling back to an earlier tag by hand, and publishing a module registry.

## Security Model

- **Loopback by default** — The Web UI and HTTP API bind only to `127.0.0.1` unless `--host` / `BOARDS_HOSTS` is explicitly set. Every browser caller reaching `boardd` acts with the privileges of the OS user running `boardd` (including editing custom slot scripts), so extra bind addresses must be restricted to trusted private networks (such as a personal Tailnet). Requests with unrecognized `Host` headers and cross-site write requests are rejected.
- **Authenticated remote MCP** — `/mcp` is enabled unconditionally on loopback and the local Unix socket, but returns `404` on non-loopback addresses unless `BOARDS_MCP_TOKEN` is configured and clients present `Authorization: Bearer <token>`. Behind a reverse proxy (`--origin` or `--base-path` set) loopback counts as a non-loopback address too, because the proxy forwards outside requests there; only the Unix socket stays open without a token.
- **Reverse proxies** — The page has no login of its own; when it is published through a reverse proxy, the proxy must restrict who reaches it.
- **Local socket permissions** — The CLI communicates with `boardd` over a mode `0600` Unix domain socket inside the state directory (whose SQLite database is also mode `0600`).
- **Write-only credentials** — Module configuration fields declared as `type: "password"` (such as controller tokens) and module registry tokens are write-only: they are never returned in API payloads, rendered in the UI, or written to logs or operation history.
- **Coordination vs. OS isolation** — Board leases and console input gates prevent concurrent interference among cooperating users and agents; they are not an OS privilege boundary against processes running under the same system account.

## Development

```sh
pnpm install
pnpm run typecheck      # TypeScript strict type check (tsc --noEmit)
pnpm run build          # Bundle server, CLI, client library, and Web UI into dist/
pnpm test               # Run Vitest suite against fake hardware harnesses
pnpm run preview        # Launch Web UI on a fake bench (seeded boards, leases, scan & market)
```

> **Hardware safety**: Automated tests and `pnpm run preview` always run against in-memory fake hardware (fake power modules, console backend, USB `sysfs`, and `fastboot`). Never point tests at a live hardware lab.

### Repository Layout

| Path | Purpose |
| --- | --- |
| `src/contracts/` | Versioned capability contracts (`lab.*@1`) and input schema validator |
| `src/kernel/` | Vendor-neutral target registry, run store, and contract router |
| `src/server/` | `boardd` daemon: core service, SQLite store, HTTP/SSE API, local USB/fastboot hardware, MCP server (`mcp/`), module supervisor (`modules/`) |
| `src/cli/` | `boards` command-line client |
| `src/shared/` | Shared TypeScript types (`boardlab/types`) and client SDK (`boardlab/client`) |
| `src/ui/` | React Web UI (`app/`, shared `components/`, domain `features/`, design-token `styles/`) |
| `skills/boards/` | Claude Code skill teaching MCP and CLI board workflows |
| `tests/` | Unit and integration test suites using simulated hardware |

Each source directory has its own `AGENTS.md` with the rules for that layer, under the baseline in the root [AGENTS.md](AGENTS.md).

`boardd` executes directly from `dist/`, so running `pnpm run build` updates what the next `boardd` start runs. Restart a live `boardd` instance only when no boards are locked.

## Contributing

Please read [AGENTS.md](AGENTS.md) before contributing—its repository guidelines apply equally to human contributors and AI agents.

- Contribute every change upstream as a merge request. BoardLab does not carry downstream patches: no local-only changes to a deployed checkout, its `dist/` or installed modules.
- Develop every change on a dedicated topic branch rather than directly on `main`.
- Keep commits atomic, self-contained, and organized by functional module; fold fixups into the commit they belong to before merging.
- Sign off every commit under the Developer Certificate of Origin (`git commit -s`), without AI attribution trailers.
- Ensure `pnpm run typecheck`, `pnpm run build`, and `pnpm test` pass before submitting changes. GitHub Actions runs the same checks on every pull request.
- Always acquire a board lock before operating on real hardware, and never trigger a hardware scan on a shared lab without the lab owner's permission.

## License

BoardLab is released under the [MIT License](LICENSE).
