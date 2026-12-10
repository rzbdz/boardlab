# Tests (`tests/`)

Vitest suites (`*.spec.ts`), run with `pnpm test`. They run against fake hardware in temporary directories and must pass on any machine without a lab, a network or a running boardd.

## Layout

| Path | Covers |
| --- | --- |
| `kernel.spec.ts` | Contracts, schema validation, registry, runs, router, and the architecture boundary of `src/kernel` and `src/contracts`. |
| `boardd.spec.ts` | The service and HTTP API on the fake bench: boards, slots, locks and queue, consoles, boot, scan, labs, history. |
| `modules.spec.ts` | Module loading, exclusive groups, installs, sources, files and firmware. |
| `remote-peer.spec.ts` | Two boardd instances sharing boards through the peer module. |
| `mcp.spec.ts`, `mcp-safety.spec.ts` | The MCP server; see [`src/server/mcp/AGENTS.md`](../src/server/mcp/AGENTS.md). |
| `updates.spec.ts` | Self-update on temporary git repositories. |
| `fakes/bench.ts` | `Bench`: fake Home Assistant, serial ports, USB devices and fastboot wired per slot, with `press` and `emit` to drive them. |
| `helpers/mcp-env.ts` | A full fake environment and `/mcp` request helpers. |
| `helpers/hub.ts` | `HUB_DIR` (`BOARDS_TEST_HUB` or the sibling `boardlab-hub` checkout) and `hubModule()`, for tests that need the real module sources. |

## Rules

- **Never real hardware**: no real device nodes, no real Home Assistant, no real lab, no live state directory (`~/.local/state/troy-boards`), no running boardd. Inject the bench through `BoardService` options.
- **Isolated**: each test makes its own temporary state directory and removes it. Do not depend on the order of tests, on files outside the repository except through `helpers/hub.ts`, or on the host's `PATH`; give spawned modules the `PATH` they need. Tests that need the hub checkout skip with `skipIf` when it is missing.
- **No fixed sleeps**: wait for a condition with a bounded poll (`waitFor`) and fake the clock where the code takes one (`now`, `sleep`, timings in options). A test that passes only because a sleep was long enough is a broken test.
- **Network**: only the test that syncs the official module source from the real GitLab touches the network. Keep it that way; every other source test uses a temporary hub.
- **Timeouts**: give tests that start processes an explicit timeout instead of raising the global default.
- **Regression tests**: a bug fix comes with a test that fails without the fix. Show that it failed when you report the fix.
- **Flaky is failing**: a test that fails intermittently is fixed at its cause, not retried or skipped.
