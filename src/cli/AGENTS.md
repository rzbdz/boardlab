# CLI (`src/cli/`)

`boards`, the command-line client. `boards serve` starts boardd and `boards mcp` runs the MCP stdio bridge; every other command is a thin client of boardd over its Unix socket through `BoardsClient`.

## Rules

- **Thin client**: a command parses arguments, calls one `BoardsClient` method and prints the result. No board logic, lock policy or hardware access here; if a command needs a new behaviour, add it to the service and the client first.
- **Output**: human output is Chinese, short and stable. Every command supports `--json` and then prints the API result unchanged, so scripts can rely on it.
- **Identity**: the holder is `--as`, else `BOARDS_HOLDER`, else `user:$USER`, normalized in `holder.ts` with `$USER` as an agent's default owner. Lease tokens are kept under the full form; one saved under an old spelling is found and moved. Human output shows holders through `describeHolder`; `--json` keeps the full string. `boards mcp` resolves its holder through `src/server/mcp/identity.ts`, never here.
- **Paths**: file arguments are resolved to absolute paths before they are sent; a bare name such as `fsbl` is a firmware name and is sent as is.
- **Help**: every command and option appears in the usage text at the top of `main.ts`, in the same style. Update it in the same commit as the command.
- **Errors**: print boardd's message as it is and exit non-zero. Do not reword server errors.
- `main.ts` is close to its limit; when adding a family of commands, move them into their own file under `src/cli/` and dispatch to it.
