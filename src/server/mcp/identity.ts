import { userInfo } from 'node:os'
import { buildHolder, holderToken, isHolderName, isPerson, normalizeHolder } from '../../shared/holder.ts'
import type { McpCaller } from './types.ts'

/**
 * The holder of a new MCP session: the agent it asked to be, or one generated from its client's name and the first
 * 8 characters of the session id. Never a person, whatever was asked for.
 */
export function sessionHolder(requested: string | undefined, sessionId: string, clientName?: string, owner?: string): string {
  if (requested && !isPerson(requested)) return requested
  return buildHolder({ kind: 'agent', owner: isHolderName(owner) ? owner : undefined, client: holderToken(clientName, 'mcp'), session: sessionId.slice(0, 8) })
}

/**
 * The agent an HTTP request asks to be, in full form, or undefined to generate one. Over the Unix socket http.ts has
 * already normalized `X-Boards-Holder` into `caller.holder`; elsewhere the header is normalized here with the caller's
 * owner. An unknown prefix throws `HolderError`.
 */
export function resolveHttpHolder(headerValue: string | string[] | undefined, caller: McpCaller): string | undefined {
  const requested = caller.listener === 'unix'
    ? caller.holder
    : typeof headerValue === 'string' ? normalizeHolder(headerValue, caller.owner) : undefined
  return requested && !isPerson(requested) ? requested : undefined
}

export interface StdioHolderResult {
  holder: string
  warning?: string
}

/** `boards mcp`: `--as`, then `BOARDS_HOLDER`, then `CLAUDE_CODE_SESSION_ID` as `agent:<user>:claude/<id>`, then `agent:<user>:mcp/<pid>`. */
export function resolveStdioHolder(
  asFlag: string | undefined,
  env: NodeJS.ProcessEnv,
  pid: number = process.pid,
): StdioHolderResult {
  const user = env.USER || userInfo().username
  if (asFlag !== undefined) {
    let holder: string
    try {
      holder = normalizeHolder(asFlag, user)
    } catch (error) {
      throw new Error(`--as ${(error as Error).message}`)
    }
    if (isPerson(holder)) throw new Error(`MCP 服务不能以人类身份（${holder}）运行，请改用 agent:<主人>:<客户端>/<会话>，例如 agent:${user}:codex/s1`)
    return { holder }
  }

  let warning: string | undefined
  const envHolder = env.BOARDS_HOLDER?.trim()
  if (envHolder) {
    try {
      const holder = normalizeHolder(envHolder, user)
      if (!isPerson(holder)) return { holder }
      warning = `[boards mcp] 忽略环境变量 BOARDS_HOLDER=${envHolder}：MCP 服务不能以 user: 身份运行，将使用下一个来源`
    } catch (error) {
      warning = `[boards mcp] 忽略环境变量 BOARDS_HOLDER：${(error as Error).message}`
    }
  }

  const owner = isHolderName(user) ? user : undefined
  const claudeSession = env.CLAUDE_CODE_SESSION_ID?.trim()
  if (claudeSession) {
    try {
      return { holder: buildHolder({ kind: 'agent', owner, client: 'claude', session: claudeSession }), warning }
    } catch {}
  }
  return { holder: buildHolder({ kind: 'agent', owner, client: 'mcp', session: String(pid) }), warning }
}
