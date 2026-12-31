import type { ServerResponse } from 'node:http'
import type { BoardService } from '../service.ts'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const
export const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number, message: string, data?: unknown }
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: McpToolAnnotations
}

export interface McpToolResult {
  content: Array<{ type: 'text', text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export type McpListenerKind = 'unix' | 'loopback' | 'network'

export interface McpCaller {
  holder: string
  /** The person an agent without an owner works for, when it is known. */
  owner?: string
  local: boolean
  listener: McpListenerKind
}

export interface McpSession {
  id: string
  holder: string
  tokens: Map<string, string>
  queuedBoards: Set<string>
  initialized: boolean
  protocolVersion: string
  lastUsedAt: number
  sseClients: Set<ServerResponse>
  fromUnix?: boolean
  stateless?: boolean
  ended?: boolean
  sseGraceTimer?: ReturnType<typeof setTimeout>
}

export interface BoardMcpServerOptions {
  mcpToken?: string
  sseGraceMs?: number
  lockWaitTimeoutMs?: number
  maxSessions?: number
}

export interface DynamicToolAdapter {
  listTools(): McpToolDefinition[]
  /** `signal` is aborted when the MCP client goes away before the answer. */
  callTool(name: string, args: Record<string, unknown>, caller: { holder: string, token?: string | null }, signal?: AbortSignal): Promise<unknown> | null
}

export interface McpToolContext {
  service: BoardService
  session: McpSession
  signal?: AbortSignal
  lockWaitTimeoutMs?: number
}

export interface McpToolEntry {
  definition: McpToolDefinition
  readOnly: boolean
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<McpToolResult> | McpToolResult
}
