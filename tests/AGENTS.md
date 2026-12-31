# Tests (`tests/`)

Vitest suites (`*.spec.ts`), run with `pnpm test`. They run against fake hardware in temporary directories and must pass on any machine without a lab, a network or a running boardd.

## Layout

| Path | Covers |
| --- | --- |
| `holder.spec.ts` | Holder syntax, normalization, old spellings and how holders are described. |
| `identity.spec.ts` | Holders through boardd's entry points: old spellings and tokens across a restart, MCP identity, four distinct actors. |
| `kernel.spec.ts` | Contracts, schema validation, registry, runs, router, and the architecture boundary of `src/kernel` and `src/contracts`. |
| `boardd.spec.ts` | The service and HTTP API on the fake bench: boards, slots, locks and queue, consoles, boot, scan, migrations, history. |
| `modules.spec.ts` | Module loading, exclusive groups, installs, sources, files and firmware. |
| `module-*.spec.ts`, `firmware-scan.spec.ts`, `external-*.spec.ts`, `serial-mux-module.spec.ts`, `power-providers.spec.ts` | One module contract or bridge each, mostly with a real module process from `fakes/`; they run without the hub. |
| `reverse-proxy.spec.ts` | `--origin` and `--base-path`: paths, Host and Origin checks, `/mcp`, and the options of `boards serve`. |
| `request-targets.spec.ts` | Raw requests with targets the URL parser refuses or misreads, on a TCP listener, the Unix socket and below a base path. |
| `remote-peer.spec.ts` | Two boardd instances sharing boards through the peer module. The people-and-agents test needs remote-peer 0.2.0 and says so when it skips. |
| `mcp.spec.ts`, `mcp-safety.spec.ts` | The MCP server; see [`src/server/mcp/AGENTS.md`](../src/server/mcp/AGENTS.md). |
| `updates.spec.ts` | Self-update on temporary git repositories; module updates and the offer a module follows when several sources offer it. |
| `ui-*.spec.ts`, `frontend-module.spec.ts` | The web page: pure functions, and the real components mounted in Node, clicked and read as a person sees them; frontends that modules offer. |
| `ui-overridable*.spec.ts`, `ui-frontend-loader.spec.ts`, `ui-overrides-app.spec.ts` | Version 2 frontends: the override mechanism, that every component is overridable and exported, loading and its failures, and overrides inside the mounted page. |
| `fakes/frontend-example/` | A complete version 2 frontend module without a build step; `pnpm run preview` installs it as 示例外观. |
| `external-lease-tokens.spec.ts` | Lease tokens boardd keeps for a `lease-tokens` module: people only, the same lease only, across restarts, never shown; local and external boards allow the same callers. |
| `fakes/external-board-module.mjs`, `helpers/external-lab.ts` | A strict external-boards module with a persistent lab, queue promotion, direct lab use (`POST /lab`) and `--wrap` for a lab with holders of its own; `startLab` installs it into a test boardd, optionally with `lease-tokens` or on an existing state directory. |
| `fakes/bench.ts` | `Bench`: fake `lab.power@1` providers, `ConsoleBackend`, serial ports, USB devices and fastboot wired per slot, with `press` and `emit` to drive them. |
| `fakes/mux-framing.ts` | Length-prefixed JSON framing helper for fake serial daemon sockets in console module tests. |
| `helpers/mcp-env.ts` | A full fake environment and `/mcp` request helpers. |
| `helpers/ui-dom.ts` | Just enough of a browser for react-dom to mount components in Node, with `render`, `click`, `press`, `pressFocused`, `typeInto`, `stubFetch`, a fake `EventSource`, focus (`document.activeElement`, no focus events) and iframes whose `contentWindow` takes listeners (`loadFrame`, `pressInFrame`), `sessionStorage`, and `location.replace`, which only records the address in `fakeLocation.replaced`; `openPageAt` takes a query too. Import it before any component. It has no layout and no default actions (Tab does not move the focus): check sizes, focus order and themes in `pnpm run preview`. |
| `helpers/ui-shell.ts`, `helpers/ui-boards.ts` | A test `State` with the shell context around a component, and boards and modules for it. |
| `helpers/ui-boards-page.ts`, `ui-overrides-boards.types.tsx` | The boards page and the frame on a test boardd, for the boards override tests; a frontend against `boardlab/ui` that overrides every part, checked by the type check only (vitest maps `boardlab/ui` to `src/ui/frontend/sdk.ts`). |
| `helpers/ports.ts` | `freePort()`: a port the system hands out, for a test boardd's HTTP listener. |
| `helpers/hub.ts` | `HUB_DIR` (`BOARDS_TEST_HUB` or the sibling `boardlab-hub` checkout) and `hubModule()`, for tests that need the real module sources. |

## Rules

- **Never real hardware**: no real device nodes, no real Home Assistant, no real lab, no live state directory (`~/.local/state/troy-boards`), no running boardd. Inject the bench through `BoardService` options.
- **Isolated**: each test makes its own temporary state directory and removes it. Do not depend on the order of tests, on files outside the repository except through `helpers/hub.ts`, or on the host's `PATH`; give spawned modules the `PATH` they need. Tests that need the hub checkout skip with `skipIf` when it is missing.
- **No fixed sleeps**: wait for a condition with a bounded poll (`waitFor`) and fake the clock where the code takes one (`now`, `sleep`, timings in options). A test that passes only because a sleep was long enough is a broken test.
- **Network**: the only network test (syncing and installing from the official module source on GitHub) is opt-in with `BOARDS_TEST_NETWORK=1`, which CI does not set. Run it by hand when changing the module marketplace or the official source; every other source test stays offline.
- **Timeouts**: give tests that start processes an explicit timeout instead of raising the global default.
- **Coverage with every change**: a new feature comes with tests for what it does and how it fails (invalid input, missing module, lock held, and so on). A change to existing behaviour updates the tests that cover it in the same commit.
- **Regression tests**: a bug fix comes with a test that fails without the fix. Show that it failed when you report the fix.
- **No bypasses**: a test passes because the code is right, never because the test was bent. Do not:
  - skip, disable or delete a failing test (`skip`, `todo`, `skipIf` outside the hub and network rules above, commenting it out), or commit `.only`;
  - weaken an assertion until it passes (dropping checks, loosening an exact match, asserting on a mock instead of the result), or rewrite the expected value to match wrong output;
  - mock or stub the code under test, or fake the layer the test is meant to exercise;
  - add test-only branches to production code (checks for `NODE_ENV`, `VITEST` or similar) or special-case test inputs;
  - catch and swallow the error a test should surface, or raise timeouts and retries to hide a race.

  If a test is wrong, fix it and say why in the commit message. If a test cannot pass for a reason outside the change, stop and report it instead of working around it.
- **Flaky is failing**: a test that fails intermittently is fixed at its cause, not retried or skipped.
