# Identities

Every lock, queue entry, action and run names a **holder**. There are two kinds, and only the kind decides what a holder may do.

| Kind | Form | Example |
| --- | --- | --- |
| Person | `user:<name>` | `user:troy` |
| Agent | `agent:<owner>:<client>/<session>` | `agent:troy:codex/session-123` |

- `owner` is the person the agent works for, the same name that person uses in `user:<name>`. `client` is whatever the program calls itself; BoardLab keeps no list of clients. `session` tells two runs of one client apart and may be missing.
- A holder from another BoardLab host ends in `@<origin>`: `user:a@lab-b`, `agent:a:codex/s1@lab-b`. On the host that owns the board the peer module adds an opaque part after `~`, which identifies the peer and its token. Two people with the same name on different hosts are therefore different holders.
- Names are declared by the caller, as they always were. They attribute actions; the lease token is what proves a lease.

So these four are all distinct, in locks, queues, history and on the page: `user:b`, `agent:b:codex/s1`, `user:a@lab-b`, `agent:a:codex/s2@lab-b`.

## Input

Callers may leave out what BoardLab can fill in. One function normalizes a holder where a request enters (Unix socket, `/mcp`, CLI); everything behind it sees only the full form.

| Given | Becomes |
| --- | --- |
| `agent:codex/s1` | `agent:<caller>:codex/s1` |
| `agent:nightly` | `agent:<caller>:nightly` |
| `claude:<id>`, `codex:<id>`, `mcp:<id>`, `dsh:<id>`, `workspace:<id>` | `agent:<caller>:<prefix>/<id>` |
| any other prefix | refused, with the correct form in the message |

`<caller>` is the operating system user on the CLI, the Unix socket and loopback. A network MCP client names its person in `X-Boards-User`; without it the owner stays out (`agent:codex/s1`) and is shown as unknown rather than attributed to whoever runs boardd. A holder that already has an origin is never given a local owner.

The five prefixes are the ones BoardLab accepted before; the list is closed. Held leases and queue entries stored under them are renamed when boardd starts, so a client that reconnects under its old name still finds them. History is not rewritten.

## Rules

- Taking a lock by force, and matching a lease by name without its token, are for people. An MCP session is never a person.
- Anything that cannot be recognized as a person is treated as an agent, never the other way round.
- `src/shared/holder.ts` is the only place that parses or builds holders. The server, the CLI and the page use it.
