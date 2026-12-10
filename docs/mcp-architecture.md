# MCP 服务端结构

boardd 的 MCP 服务端放在 `src/server/mcp/`，对外只有两个入口：`http.ts` 用 `BoardMcpServer` 处理 `/mcp`，`service.ts` 只引用 `mcp/types.ts` 里的类型（模块工具的适配接口）。`boards mcp` 的 stdio 桥在 `mcp/stdio.ts`，由 `src/cli/main.ts` 引用。

## 分层

依赖只能从上往下：

```
transport   mcp/http-transport.ts   mcp/stdio.ts
              │
server      mcp/server.ts           JSON-RPC 分发：initialize、tools/*、resources/*、prompts/*
              │
features    mcp/tools/*.ts          每组工具：定义 + 处理
            mcp/catalog.ts          resources、resource templates、prompts
              │
core        mcp/sessions.ts         会话、会话里存的租约令牌、过期清理、会话结束
            mcp/identity.ts         holder 的格式和来源规则
            mcp/args.ts             参数校验、toolOk/toolErr、更新提示
            mcp/types.ts            JSON-RPC 和工具的类型
```

- 工具只通过 `BoardService` 的公开方法操作板子，不碰数据库，也不碰别的工具组。
- 工具拿到的是一个上下文 `{ service, session, signal }`；读写租约令牌只走 `sessions.ts` 提供的方法，不直接改会话对象的字段。
- holder 怎么定（格式、哪些前缀不收、请求头和环境变量的先后）只写在 `identity.ts`，传输层和会话都调用它，不各写一份。
- 会话结束（DELETE、stdio 断开、过期清理）只有 `sessions.ts` 一个出口，结束时要做的事（放锁、退出排队）挂在这个出口上。
- 传输层只管 HTTP/stdio 的收发、会话头、访问控制，不解释具体工具。
- `mcp/` 里的文件不引用 `http.ts`、`main.ts` 或 CLI。

## 工具分组

| 文件 | 工具 |
|---|---|
| `tools/boards.ts` | board_list、board_show、board_log、board_history、board_runs、board_firmware_list、board_fastboot_status |
| `tools/leases.ts` | board_lock、board_queue、board_unqueue、board_unlock |
| `tools/control.ts` | board_reset、board_fastboot、board_send、board_stage、board_boot、board_flash、board_fastboot_command |
| `tools/scan.ts` | board_scan、board_scan_status、board_proposals_resolve |
| `tools/lab.ts` | boardlab_updates、boardlab_modules |
| `tools/modules.ts` | 模块声明的 `mod_*` 工具（经 `DynamicToolAdapter`） |

每个工具文件导出一个数组，元素是 `{ definition, readOnly, run(args, ctx) }`；`server.ts` 把它们合并成工具表，不再用一个大 `switch`。新增工具放进对应的组；不属于任何组时新建一个文件，不塞进 `server.ts`。

## 约定

- **身份**：MCP 会话的 holder 不能是 `user:`，MCP 不能以人的身份操作，抢锁这类只给人的操作也就碰不到。HTTP 的 holder 取 `X-Boards-Holder`，没有或不合格时生成 `mcp:<客户端>-<会话前 8 位>`。stdio 依次取 `--as`、`BOARDS_HOLDER`、`CLAUDE_CODE_SESSION_ID`（记作 `claude:<id>`），最后才是 `mcp:<用户>-<pid>`。
- **网络访问**：loopback 和 Unix socket 上的 `/mcp` 照常可用；其它监听地址（如 Tailscale）只有设置了 `BOARDS_MCP_TOKEN` 才提供，请求要带 `Authorization: Bearer <token>`，没设置时返回 404。
- **会话结束**：DELETE、stdio 断开（SSE 断开后 5 秒没回来）、24 小时未用、超出数量上限或服务关闭，都算会话结束。结束时释放这个会话持有的锁、撤掉它的排队，操作记录写「MCP 会话结束自动释放」，不复位板子。同名 holder 还有别的活会话时，不动只能按名字找到的锁。
- **等锁**：`board_lock` 带 `wait` 最多等 1 小时，超时退出队列并报错。
- **无会话请求**：不带 `Mcp-Session-Id` 的请求只能调用只读工具，不保存租约令牌。

## 大小

- `mcp/` 下每个文件不超过 300 行，`tools/*.ts` 不超过 250 行。
- 超过时按职责再拆，不要把逻辑挪回 `server.ts`。

## 测试

- `tests/helpers/mcp-env.ts`：共用的假硬件环境和 `/mcp` 请求工具。
- `tests/mcp.spec.ts`：协议、传输、配置、模块工具。
- `tests/mcp-safety.spec.ts`：锁、会话、身份、拒绝的操作。
