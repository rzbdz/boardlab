# Identities

Every lock, queue entry, action and run names a **holder**. There are two kinds, and only the kind decides what a holder may do.

| Kind | Form | Example |
| --- | --- | --- |
| Person | `user:<name>` | `user:troy` |
| Agent | `agent:<owner>:<client>/<session>` | `agent:troy:codex/session-123` |

- `owner` is the person the agent works for, the same name that person uses in `user:<name>`. `client` is whatever the program calls itself; BoardLab keeps no list of clients. `session` tells two runs of one client apart and may be missing.
- A holder from another BoardLab host ends in `@<origin>`: `user:a@lab-b`, `agent:a:codex/s1@lab-b`. On the host that owns the board the peer module adds an opaque part after `~`, which identifies the peer and its token. Two people with the same name on different hosts are therefore different holders.
- Names are declared by the caller, as they always were. They attribute actions; the lease token is what proves a lease.

So these four are all distinct, in locks, queues, history and on the page: `user:b`, `agent:b:codex/s1`, `user:a@lab-b~n_1~tk_1`, `agent:a:codex/s2@lab-b~n_1~tk_1`.

## Syntax

| Part | Characters | Length |
| --- | --- | --- |
| person name, owner | `A-Z a-z 0-9 _ . - @` | 1–64 |
| client | `A-Z a-z 0-9 _ . -` | 1–64 |
| session | `A-Z a-z 0-9 _ . - : /` | 1–128 |
| origin | `A-Z a-z 0-9 _ . -` | 1–64 |
| opaque part after `~` | `A-Z a-z 0-9 _ . - ~` | 1–128 |

A whole holder is at most 256 characters: enough for a 40-character owner, a client, a UUID session, an origin and the peer's opaque part. Whitespace is never part of a holder; callers' surrounding whitespace is trimmed where a request enters, and the result is checked as a whole, so ` user:x` and `USER:x` are not people.

Names may contain `@` (`user:a@corp.com`, `agent:a@corp.com:codex/s1`); a client may not. An origin is therefore read **at the last `@`**, and only where it cannot be a name:

- When the holder carries the host's `~` part, the part between the last `@` and the first `~` after it is the origin. No local name contains `~`.
- On a board another host owns (`Board.remote` set), the peer module reports its lease and queue as `user:a@<origin>` and `agent:a:codex/s1@<origin>`, and this node's own holders exactly as they were. There the part after the last `@` is the origin even without `~`.
- Everywhere else an `@` belongs to the name: `user:a@corp.com` is the local person `a@corp.com`.

History rows always name holders that entered this boardd (the peer module on the host gives them the `~` part), so history reads them by the first two rules, whatever their board. One string is ambiguous by syntax alone: on a remote board, a local person called `a@lab-b` reads as `a` from `lab-b`, unless that person is the viewer, who is shown as 你 by exact match.

When the peer module has to clean or shorten a name part from another host, it keeps a readable prefix and appends `~<12 hex digest>` (`user:a_corp.com~5e9dce465b4c@lab-b~n_1~tk_1`). Such parts are accepted only together with an origin. The page and the CLI drop the digest when showing the name (`a_corp.com（lab-b）`); grouping keeps it, so the holder stays distinct from one without the digest.

The peer module counts a caller as a person only for `user:<name>` without whitespace, `~`, `:` or `/`. A local person in BoardLab satisfies that and more.

## Input

Callers may leave out what BoardLab can fill in. One function normalizes a holder where a request enters (Unix socket, `/mcp`, CLI); everything behind it sees only the full form, and `BoardService` refuses anything else.

| Given | Becomes |
| --- | --- |
| `agent:codex/s1` | `agent:<caller>:codex/s1` |
| `agent:nightly` | `agent:<caller>:nightly` |
| `claude:<id>`, `codex:<id>`, `mcp:<id>`, `dsh:<id>`, `workspace:<id>` | `agent:<caller>:<prefix>/<id>` |
| any other prefix | refused, with the correct form in the message |

`<caller>` is the operating system user on the CLI, the Unix socket and loopback (a page or MCP client on loopback that names its person in `X-Boards-User` gets that name instead). A network MCP client names its person in `X-Boards-User`; without it the owner stays out (`agent:codex/s1`) and is shown as unknown rather than attributed to whoever runs boardd. When boardd runs behind a reverse proxy (`--origin` or `--base-path` set), an MCP client on loopback counts as a network client, since the proxy forwards outside requests there. A holder that already has an origin is never given a local owner.

MCP never acts as a person: when the requested holder is a person, or none is given, the session gets `agent:<caller>:<client>/<first 8 of the session id>`. `boards mcp` uses `--as`, then `BOARDS_HOLDER`, then `CLAUDE_CODE_SESSION_ID` as `agent:<user>:claude/<id>`, then `agent:<user>:mcp/<pid>`.

## Old spellings

The five prefixes in the table are the ones BoardLab accepted before; the list is closed. When boardd starts, held leases and queue entries stored under them are renamed to the full form, with the user running boardd as owner unless the holder has an origin. The lease's token and gate token stay, so a client that reconnects under its old name, or with its old token, still finds them; if renaming puts one holder in a queue twice, the earlier entry stays. Finished leases, history, scans and runs keep what they recorded, and the page shows such a record by its client (`claude`) without inventing an owner. The CLI looks up a lease token under the full form, then under the old spellings, and moves it.

Holders stored as `agent:<something>` before have no owner and are left as they are. Leases an agent took through a remote-peer 0.1.x host are stored there as `user:codex_…@…`; boardd cannot tell them from people and leaves them alone.

## Display

| Holder | Shown to `user:b` |
| --- | --- |
| `user:b` | 你 |
| `user:lin` | lin |
| `agent:b:codex/s1` | 你的 codex |
| `agent:lin:codex/s1` | lin 的 codex |
| `agent:codex/s1` | 未知用户的 codex |
| `user:a@lab-b~n_1~tk_1` | a（lab-b） |
| `agent:a:codex/s2@lab-b~n_1~tk_1` | a 的 codex（lab-b） |
| `claude:abc` (old record) | claude |

The tooltip holds the full string. When two runs of one client appear on the same board, each label gets its session tag (`你的 claude #abac95e5`). History groups and filters actors by everything but the session, so different people and different owners' agents stay apart.

## Rules

- Taking a lock by force, and matching a lease by name without its token, are for people. An MCP session is never a person.
- On a board an external module serves, a person acts by name in the same way: the module adds the token, or boardd adds the one it keeps when the module declares `lease-tokens`; an agent always presents its own.
- Anything that cannot be recognized as a person is treated as an agent, never the other way round.
- `src/shared/holder.ts` is the only place that parses or builds holders. The server, the CLI and the page use it.
