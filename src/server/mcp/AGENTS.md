# MCP server (`src/server/mcp/`)

boardd's MCP server. It has two entry points from outside this directory: `src/server/http.ts` serves `/mcp` through `BoardMcpServer`, and `src/cli/main.ts` runs the stdio bridge for `boards mcp` from `stdio.ts`. `src/server/service.ts` imports only the types in `types.ts` (the adapter for module tools).

## Layers

Dependencies go downward only:

```
transport   http-transport.ts   stdio.ts
              │
server      server.ts           JSON-RPC dispatch: initialize, tools/*, resources/*, prompts/*
              │
features    tools/*.ts          one group of tools each: definitions and handlers
            catalog.ts          resources, resource templates, prompts
              │
core        sessions.ts         sessions, the lease tokens they hold, expiry, session end
            identity.ts         holder format and where it comes from
            args.ts             argument checking, toolOk / toolErr, update notices
            types.ts            JSON-RPC and tool types
```

- Tools act on boards only through `BoardService`'s public methods. They never touch the database and never call another tool group.
- A tool receives a context `{ service, session, signal }`. Lease tokens are read and written only through the methods `sessions.ts` provides, never by changing session fields directly.
- Where a holder comes from (header versus environment, generated names) lives only in `identity.ts`; its format lives in `src/shared/holder.ts`. Transports and sessions call it; nobody writes a second copy.
- A session ends through exactly one path in `sessions.ts`. What happens at the end (releasing leases, leaving queues) hangs off that path.
- Transports handle HTTP and stdio framing, session headers and access control. They do not interpret tools.
- Nothing in `mcp/` imports `http.ts`, `main.ts` or the CLI.

## Tool groups

| File | Tools |
| --- | --- |
| `tools/boards.ts` | `board_list`, `board_show`, `board_log`, `board_history`, `board_runs`, `board_firmware_list`, `board_fastboot_status` |
| `tools/leases.ts` | `board_lock`, `board_queue`, `board_unqueue`, `board_unlock` |
| `tools/control.ts` | `board_reset`, `board_fastboot`, `board_send`, `board_stage`, `board_boot`, `board_flash`, `board_fastboot_command` |
| `tools/scan.ts` | `board_scan`, `board_scan_status`, `board_proposals_resolve` |
| `tools/lab.ts` | `boardlab_updates`, `boardlab_modules` |
| `tools/modules.ts` | the `mod_*` tools modules declare, through `DynamicToolAdapter` |

Each tool file exports an array of `{ definition, readOnly, run(args, ctx) }`; `server.ts` merges them into one table instead of a large `switch`. A new tool goes into its group; when it fits none, it gets a new file, never `server.ts`. Every tool states `readOnly` truthfully: stateless requests may only call read-only tools.

## Rules

- **Identity**: holders follow [docs/identity.md](../../../docs/identity.md) and are parsed only by `src/shared/holder.ts`. An MCP holder is never a person, so MCP cannot act as one and human-only operations such as taking a lock by force stay out of reach. Over HTTP the holder comes from `X-Boards-Holder`, normalized with the caller's owner (the OS user on the Unix socket and loopback, `X-Boards-User` when valid, none for a network client without it); an unknown prefix is refused with 400. When the header is missing or names a person, boardd makes `agent:[<owner>:]<client>/<first 8 of the session id>`. Over stdio the order is `--as`, `BOARDS_HOLDER`, `CLAUDE_CODE_SESSION_ID` (as `agent:<user>:claude/<id>`), then `agent:<user>:mcp/<pid>`.
- **Network access**: `/mcp` works on loopback and the Unix socket. On any other listener it exists only when `BOARDS_MCP_TOKEN` is set, and then requires `Authorization: Bearer <token>`; without the variable it answers 404. With `--origin` or `--base-path` set, boardd is behind a reverse proxy and cannot tell outside requests from local ones, so `http.ts` passes every TCP listener as `network` (token required, no assumed owner); the Unix socket and stdio are unchanged.
- **Session end**: DELETE, a closed stdio bridge (its event stream gone for more than 5 seconds), 24 hours unused, eviction past the session limit and server shutdown all end a session. Ending releases the session's leases and withdraws its queue entries, recording 「MCP 会话结束自动释放」, without resetting any board. When another live session shares the holder, a lease that can only be found by holder name is left alone.
- **Waiting**: `board_lock` with `wait` waits at most one hour, then leaves the queue and fails.
- **Stateless requests**: a request without `Mcp-Session-Id` may call read-only tools only and never stores a lease token.
- **Batches**: an empty JSON-RPC batch is invalid (400, `-32600`).

## Size limits

No file in `mcp/` over 300 lines; no `tools/*.ts` over 250 lines. Split by responsibility when a file grows; do not move logic back into `server.ts`.

## Tests

- `tests/helpers/mcp-env.ts`: the shared fake-hardware environment and `/mcp` request helpers.
- `tests/mcp.spec.ts`: protocol, transports, client configuration, module tools.
- `tests/mcp-safety.spec.ts`: locks, sessions, identity and the operations MCP must refuse.
- `tests/reverse-proxy.spec.ts`: `/mcp` with `--origin` or `--base-path` set, and base path parsing.

A change to identity, session end, network access or a tool's `readOnly` flag needs a test in `mcp-safety.spec.ts`.
