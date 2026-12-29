import type { BoardEvent } from '../../shared/types.ts'
import { BoardError, type BoardService } from '../service.ts'
import { toolErr } from './args.ts'
import { getPrompt, PROMPTS, readResource, RESOURCE_TEMPLATES, STATIC_RESOURCES } from './catalog.ts'
import type { SessionStore } from './sessions.ts'
import { boardTools } from './tools/boards.ts'
import { controlTools } from './tools/control.ts'
import { labTools } from './tools/lab.ts'
import { leaseTools } from './tools/leases.ts'
import { callModuleTool, computeModuleToolSignature, listModuleTools, moduleToolEntries } from './tools/modules.ts'
import { scanTools } from './tools/scan.ts'
import {
  DEFAULT_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type DynamicToolAdapter,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpSession,
  type McpToolDefinition,
  type McpToolEntry,
  type McpToolResult,
} from './types.ts'

const SERVER_INSTRUCTIONS = [
  'BoardLab manages shared lab development boards (local and peer-shared).',
  '1. Always call board_list first to inspect available boards, chips (die), and current leases.',
  '2. Acquire an exclusive lock via board_lock(board, purpose) before calling any control or write tool (board_reset, board_fastboot, board_send, board_stage, board_boot, board_flash, board_fastboot_command).',
  '3. Lease tokens are managed automatically by this MCP session — you do not need to pass tokens manually. Always call board_unlock(board) when finished.',
  '4. Never bypass BoardLab to access serial consoles, power controllers, or fastboot directly.',
  '5. Multi-chip boards accept an optional die parameter (e.g. "die0", "die1").',
  '6. If a response includes an updateNotice, briefly let the user know an update is available when appropriate.',
  '7. This session acts as an agent, agent:<owner>:<client>/<session> (board_list returns it as you), never as a person; only people may take a lock by force. Holders of people are user:<name>, and holders from another BoardLab host end in @<origin>.',
].join('\n')

const BUILTIN_TOOL_ENTRIES: McpToolEntry[] = [
  ...boardTools,
  ...leaseTools,
  ...controlTools,
  ...scanTools,
  ...labTools,
]

const BUILTIN_TOOL_DEFINITIONS: McpToolDefinition[] = BUILTIN_TOOL_ENTRIES.map(t => t.definition)
const BUILTIN_TOOL_MAP = new Map<string, McpToolEntry>(BUILTIN_TOOL_ENTRIES.map(t => [t.definition.name, t]))
const BUILTIN_TOOL_NAMES = new Set<string>(BUILTIN_TOOL_MAP.keys())

export class McpServer {
  private lastToolSignature = ''
  private readonly onServiceEvent: (event: BoardEvent) => void
  private readonly lockWaitTimeoutMs?: number

  constructor(
    private readonly service: BoardService,
    private readonly sessions: SessionStore,
    private readonly dynamicAdapter?: DynamicToolAdapter,
    options: { lockWaitTimeoutMs?: number } = {},
  ) {
    this.lockWaitTimeoutMs = options.lockWaitTimeoutMs
    this.lastToolSignature = computeModuleToolSignature(this.dynamicAdapter)
    this.onServiceEvent = () => {
      const nextSig = computeModuleToolSignature(this.dynamicAdapter)
      if (nextSig !== this.lastToolSignature) {
        this.lastToolSignature = nextSig
        this.broadcastToolsChanged()
      }
    }
    this.service.events.on('event', this.onServiceEvent)
  }

  async close(): Promise<void> {
    this.service.events.off('event', this.onServiceEvent)
    await this.sessions.close()
  }

  /** Broadcast MCP `notifications/tools/list_changed` to every connected SSE subscriber. */
  broadcastToolsChanged(): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    for (const session of this.sessions.values()) {
      for (const res of session.sseClients) {
        try {
          res.write(`event: message\ndata: ${payload}\n\n`)
        } catch {
          session.sseClients.delete(res)
        }
      }
    }
  }

  private allTools(): McpToolDefinition[] {
    return [...BUILTIN_TOOL_DEFINITIONS, ...listModuleTools(this.dynamicAdapter, BUILTIN_TOOL_NAMES)]
  }

  /** Direct JSON-RPC dispatch (used by both HTTP `/mcp` and unit tests). */
  async handleMessage(
    msg: unknown,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
    }
    const req = msg as Partial<JsonRpcRequest>
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return { jsonrpc: '2.0', id: req.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } }
    }
    const isNotification = req.id === undefined
    const id = req.id ?? null
    const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>

    try {
      const result = await this.dispatch(req.method, params, session, signal)
      if (isNotification) return null
      return { jsonrpc: '2.0', id, result }
    } catch (err) {
      if (isNotification) return null
      const code = typeof (err as { rpcCode?: number }).rpcCode === 'number'
        ? (err as { rpcCode: number }).rpcCode
        : -32603
      return {
        jsonrpc: '2.0',
        id,
        error: { code, message: err instanceof Error ? err.message : String(err) },
      }
    }
  }

  private async dispatch(
    method: string,
    params: Record<string, unknown>,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION
        const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION
        session.protocolVersion = negotiated
        session.initialized = true
        const version = this.service.updatesSummary().boardlab.currentVersion || '0.1.0'
        return {
          protocolVersion: negotiated,
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: 'boardlab',
            version,
          },
          instructions: SERVER_INSTRUCTIONS,
        }
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return {}
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: this.allTools() }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        if (!name) {
          throw Object.assign(new Error('Missing tool name'), { rpcCode: -32602 })
        }
        const args = (params.arguments && typeof params.arguments === 'object'
          ? params.arguments
          : {}) as Record<string, unknown>
        return this.callTool(name, args, session, signal)
      }
      case 'resources/list':
        return { resources: STATIC_RESOURCES }
      case 'resources/templates/list':
        return { resourceTemplates: RESOURCE_TEMPLATES }
      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : ''
        if (!uri) throw Object.assign(new Error('Missing resource uri'), { rpcCode: -32602 })
        return readResource(this.service, uri, session)
      }
      case 'prompts/list':
        return { prompts: PROMPTS }
      case 'prompts/get': {
        const name = typeof params.name === 'string' ? params.name : ''
        const args = (params.arguments && typeof params.arguments === 'object'
          ? params.arguments
          : {}) as Record<string, string>
        return getPrompt(name, args)
      }
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: -32601 })
    }
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    const ctx = { service: this.service, session, signal, lockWaitTimeoutMs: this.lockWaitTimeoutMs }
    const sessionRequired = (): McpToolResult => ({
      isError: true,
      content: [{ type: 'text', text: `[session-required] 工具 ${name} 需要 MCP 会话，请先调用 initialize 获取 Mcp-Session-Id` }],
    })
    try {
      const builtin = BUILTIN_TOOL_MAP.get(name)
      if (builtin) {
        if (session.stateless && !builtin.readOnly) return sessionRequired()
        return await builtin.run(args, ctx)
      }
      const modEntry = moduleToolEntries(this.dynamicAdapter, BUILTIN_TOOL_NAMES).find(e => e.definition.name === name)
      if (modEntry) {
        if (session.stateless && !modEntry.readOnly) return sessionRequired()
        const dynamicResult = await callModuleTool(this.dynamicAdapter, name, args, ctx)
        if (dynamicResult !== null) return dynamicResult
      }
      throw new BoardError('not-found', `未知工具：${name}`)
    } catch (err) {
      return toolErr(err)
    }
  }
}
