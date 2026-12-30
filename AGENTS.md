# Repository Guidelines

This file is the baseline for everyone who changes BoardLab, people and agents alike. Each source directory has its own `AGENTS.md` with the detailed rules for that layer; read the one closest to the files you change as well as this one. Where they differ, the closer file wins for its directory.

## Overview

BoardLab is a shared lab platform for physical development boards: the `boardd` daemon, the `boards` CLI, the web page boardd serves, a built-in MCP server, the client library (`boardlab/client`, `boardlab/types`) and the Claude skill in `skills/boards`.

BoardLab is standalone. Nothing in this repository may depend on an agent framework, chat host or orchestration backend. Other programs reach boards only through the MCP server (`boards mcp`, `/mcp`), the `boards` CLI, the skill or the client library.

## Upstream first

BoardLab is developed in one upstream repository, and every change is meant to land there. There are no downstream variants.

- **Never create downstream-only changes.** No patches kept only on a deployed checkout, no long-lived private forks or branches, no edits to `dist/`, no hand-patched installed modules in a state directory, no "temporary" local hacks.
- **Make every change upstreamable.** Work on a topic branch, keep the change generic, and ship it with its tests and documentation. Site-specific values (addresses, slot numbers, credentials, lab names) belong in settings, configuration or a module, never in code.
- **Tell the user every time.** When you finish a change in this repository, end your report by telling the user that the change should be submitted upstream as a merge request (pull request), and offer to prepare the branch and the description. Do this for small changes too. If the user wants to keep a change only for themselves, explain that BoardLab does not carry downstream patches and propose the generic form that upstream can take.
- **Say so before you start** when a request can only be met by a site-specific change. Propose the upstreamable alternative (a setting, a module, a module source) first.
- **Modules go upstream too.** Changes to an official module belong in the `boardlab-hub` repository, or in the module's own repository for third-party modules; never patch an installed copy.
- Do not push, open merge requests or contact maintainers yourself unless the user asks you to.

## Layout

Dependencies flow downward only. Details live in each directory's `AGENTS.md`.

| Path | What it is |
| --- | --- |
| [`src/contracts/`](src/contracts/AGENTS.md) | Versioned capability contracts and their input schemas. No internal imports. |
| [`src/kernel/`](src/kernel/AGENTS.md) | Target registry, run store and the router every provider call goes through. Imports only `src/contracts/`. |
| [`src/shared/`](src/shared/AGENTS.md) | Client library and the types shared by the server, CLI, web page and other programs. |
| [`src/server/`](src/server/AGENTS.md) | boardd: service, HTTP API, database, local USB/fastboot hardware, slots, console contract, providers, scan, updates. |
| [`src/server/modules/`](src/server/modules/AGENTS.md) | Out-of-process modules: manager, process protocol, bridges, marketplace, module firmware. |
| [`src/server/mcp/`](src/server/mcp/AGENTS.md) | The MCP server: transports, sessions, identity and tool groups. |
| [`src/cli/`](src/cli/AGENTS.md) | The `boards` CLI. |
| [`src/ui/`](src/ui/AGENTS.md) | The React web page. |
| [`tests/`](tests/AGENTS.md) | Vitest suites, the fake hardware bench and test helpers. |
| `scripts/` | `build.mjs` (esbuild into `dist/`) and `preview.mjs` (the web page on fake hardware). |
| `skills/boards/` | The Claude skill for the board workflow. Public text. |

Firmware is not part of this repository. Boot firmware and the scan probe ship in modules (`firmware-default`, `tools-scan`) from `boardlab-hub`.

## Code conventions

- **Runtime**: Node.js 24 or later, ESM (`"type": "module"`), strict TypeScript. Relative imports carry their `.ts` / `.tsx` extension; Node built-ins use the `node:` prefix (including `node:sqlite`).
- **No runtime dependencies**: `package.json` has only `devDependencies`, bundled by esbuild or used by tests. Adding a runtime dependency needs the maintainer's agreement.
- **Size**: Do not grow the large legacy files (`src/server/service.ts`, `src/server/modules/manager.ts`) with new subsystems. Put a new capability in its own focused file and wire it in thinly. Per-directory size limits are in the directory guides.
- **Languages**: Code, comments, commit messages and every `AGENTS.md` are in English. Text users see (web page, CLI output and help, server error messages) is Simplified Chinese with Chinese punctuation (`，`, `。`, `：`) and a space on each side of Latin words inside Chinese text.
- **Comments** explain why, not what. Match the density and idiom of the surrounding code.

## Security invariants

These hold across the whole codebase; the directory guides say where each is enforced.

- HTTP listens on `127.0.0.1` unless `--host` / `BOARDS_HOSTS` adds addresses. Unknown `Host` headers and cross-site writes are rejected.
- `/mcp` is served on loopback and the Unix socket; on any other address only when `BOARDS_MCP_TOKEN` is set, with `Authorization: Bearer <token>` required. With `--origin` or `--base-path` set, boardd sits behind a reverse proxy that forwards outside requests to loopback, so every TCP listener counts as another address; only the Unix socket stays open without the token.
- An MCP session never acts as a person (`user:*`), so human-only actions such as taking a lock by force stay unreachable over MCP. Ending a session releases its leases and withdraws its queue entries.
- The state database and the Unix socket are mode `0600`. Credentials (`password` fields in module configurations and module source tokens) are write-only: never returned by the API, shown on the page, logged or recorded in history.

## Reference implementations (`ref/`)

`ref/` holds other board-lab implementations, cloned for study only. It is excluded through `.git/info/exclude` and is not part of this project.

- You may study what a feature must achieve: the objects, states, user-visible behaviour and edge cases.
- Never take code, types, names, file layout, comments, configuration formats, user-facing strings or tests from `ref/`, and never import, vendor or copy from it. A rename or translation is still their code.
- Design our contracts and structure first. Convenience in a reference is not an argument for its structure.
- `ref/` stays out of the build, type check, tests and packages. No tracked file references it.

## Public repository and `internal/`

- `internal/` holds private local material: plans, notes, acceptance reports, screenshots, raw serial logs. Never commit, publish or package any of it; keep `/internal/` in `.gitignore` and never bypass it with `git add -f`. Keep it when tidying up; a fresh clone must build, run and pass the tests without it.
- Every tracked file is public. Keep out personal information, private hostnames and URLs, internal lab identifiers, credentials, state databases, CLI tokens, dependencies, build output and raw logs.
- Before committing, check `git diff --cached --name-only` and read the staged diff.

## Hardware safety and validation

- People and agents share one set of board locks. Take the lock before resetting, entering download mode, booting, flashing or typing on a console of a real board, and release it afterwards.
- A scan resets every slot it touches and restarts the serial daemons. Run one on a real lab only when its owner asks and no board is locked.
- Automated tests use the fake bench only, never a real lab or the live state directory. See [`tests/AGENTS.md`](tests/AGENTS.md).
- Check UI changes in `pnpm run preview`, which runs boardd on the fake bench in a temporary directory.
- **Every change ships with its tests.** A new feature adds tests for its behaviour, including its error paths; a bug fix adds a regression test that fails without the fix; a change to existing behaviour updates the tests that cover it. The whole suite must pass, not only the new tests. A test is made to pass by fixing the code, never by weakening or bypassing the test; see the rules in [`tests/AGENTS.md`](tests/AGENTS.md).
- Run before every change is handed over:

  ```sh
  pnpm install
  pnpm run typecheck
  pnpm run build
  pnpm test
  ```

  GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the same steps on every pull request and push to `main`, as separate `typecheck`, `build` and `test` jobs; a pull request is ready only when they pass. Before changing the workflow, run it locally with [act](https://github.com/nektos/act): `act pull_request --artifact-server-path /tmp/act-artifacts`.

- boardd runs from `dist/`, so a build changes what the next start runs. Restart a live boardd only when no board is locked and no scan is running.

## Branches and commits

- Develop every change on a dedicated topic branch, never on `main`.
- Before merging, rewrite the branch into clean commits, one functional change each, each complete and passing on its own. Fold fixes for code introduced on the same branch into the commit they belong to. A `fix:` commit on `main` is only for a defect already on `main`.
- A commit message has a concise subject and a body that describes the final change and its purpose, with no development diary. When amending or rebasing, rewrite the message to match the resulting diff.
- End every commit message with the repository owner's `Signed-off-by` (`git commit -s`). Never add AI attribution such as `Co-Authored-By` or `Generated with`.
- Agents commit without an OpenPGP signature (pass `--no-gpg-sign` if signing is configured); the maintainer signs when merging into `main`.
