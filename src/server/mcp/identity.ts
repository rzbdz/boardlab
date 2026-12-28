import type { McpCaller } from './types.ts'

export const MCP_HOLDER_RE = /^(claude|codex|dsh|workspace|mcp|agent):[^\s]{1,120}$/

export function isAllowedMcpHolder(raw: string | undefined): raw is string {
  return typeof raw === 'string' && MCP_HOLDER_RE.test(raw)
}

export function normalizeHolder(raw: string | undefined, sessionId: string, clientName?: string): string {
  if (isAllowedMcpHolder(raw)) return raw
  const safeClient = (clientName ?? 'client').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 24) || 'client'
  return `mcp:${safeClient}-${sessionId.slice(0, 8)}`
}

export function resolveHttpHolder(
  headerValue: string | string[] | undefined,
  caller: McpCaller,
): string | undefined {
  if (typeof headerValue === 'string' && isAllowedMcpHolder(headerValue)) {
    return headerValue
  }
  if (caller.local && isAllowedMcpHolder(caller.holder)) {
    return caller.holder
  }
  return undefined
}

export interface StdioHolderResult {
  holder: string
  warning?: string
}

export function resolveStdioHolder(
  asFlag: string | undefined,
  env: NodeJS.ProcessEnv,
  pid: number = process.pid,
): StdioHolderResult {
  if (asFlag !== undefined) {
    const trimmed = asFlag.trim()
    if (trimmed.startsWith('user:')) {
      throw new Error(`MCP 服务不能以人类身份（${trimmed}）运行，请改用 claude:、codex:、mcp: 或 agent: 等非 user: 持有人`)
    }
    if (!isAllowedMcpHolder(trimmed)) {
      throw new Error(`--as 持有人格式不对：${asFlag}（需为 claude:/codex:/mcp:/agent:/dsh:/workspace:<标识>）`)
    }
    return { holder: trimmed }
  }

  let warning: string | undefined
  const envHolder = env.BOARDS_HOLDER?.trim()
  if (envHolder) {
    if (envHolder.startsWith('user:')) {
      warning = `[boards mcp] 忽略环境变量 BOARDS_HOLDER=${envHolder}：MCP 服务不能以 user: 身份运行，将使用下一个来源`
    } else if (isAllowedMcpHolder(envHolder)) {
      return { holder: envHolder }
    }
  }

  const claudeSession = env.CLAUDE_CODE_SESSION_ID?.trim()
  if (claudeSession) {
    const candidate = `claude:${claudeSession}`
    if (isAllowedMcpHolder(candidate)) {
      return { holder: candidate, warning }
    }
  }

  const safeUser = (env.USER ?? 'agent').replace(/[^A-Za-z0-9_.-]/g, '') || 'agent'
  return { holder: `mcp:${safeUser}-${pid}`, warning }
}
