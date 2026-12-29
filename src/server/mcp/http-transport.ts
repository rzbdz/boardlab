/**
 * BoardLab MCP Streamable HTTP transport (`/mcp`):
 * handles POST JSON-RPC, GET SSE notifications, DELETE session, access control, and session lifecycle.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BoardService } from '../service.ts'
import { HolderError } from '../../shared/holder.ts'
import { resolveHttpHolder } from './identity.ts'
import { McpServer } from './server.ts'
import { SessionStore } from './sessions.ts'
import type { BoardMcpServerOptions, DynamicToolAdapter, JsonRpcResponse, McpCaller, McpSession } from './types.ts'

export class BoardMcpServer {
  private readonly sessions: SessionStore
  private readonly rpc: McpServer
  private readonly mcpTokenHash?: Buffer

  constructor(
    service: BoardService,
    dynamicAdapter?: DynamicToolAdapter,
    options: BoardMcpServerOptions = {},
  ) {
    const token = options.mcpToken?.trim()
    this.mcpTokenHash = token ? createHash('sha256').update(token, 'utf8').digest() : undefined
    this.sessions = new SessionStore(service, {
      sseGraceMs: options.sseGraceMs,
      maxSessions: options.maxSessions,
    })
    this.rpc = new McpServer(service, this.sessions, dynamicAdapter, {
      lockWaitTimeoutMs: options.lockWaitTimeoutMs,
    })
  }

  close(): Promise<void> {
    return this.rpc.close()
  }

  /** Broadcast MCP `notifications/tools/list_changed` to every connected SSE subscriber. */
  broadcastToolsChanged(): void {
    this.rpc.broadcastToolsChanged()
  }

  createSession(holderHint?: string, clientName?: string, opts?: { fromUnix?: boolean, owner?: string }): McpSession {
    return this.sessions.createSession(holderHint, clientName, opts)
  }

  getSession(sessionId: string): McpSession | undefined {
    return this.sessions.getSession(sessionId)
  }

  deleteSession(sessionId: string): Promise<boolean> {
    return this.sessions.deleteSession(sessionId)
  }

  /** Direct JSON-RPC dispatch (used by both HTTP `/mcp` and unit tests). */
  handleMessage(
    msg: unknown,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse | null> {
    return this.rpc.handleMessage(msg, session, signal)
  }

  private checkBearerToken(header: string | undefined): boolean {
    if (!this.mcpTokenHash || typeof header !== 'string') return false
    const match = header.match(/^Bearer\s+(.+)$/i)
    if (!match) return false
    const providedHash = createHash('sha256').update(match[1]!.trim(), 'utf8').digest()
    return timingSafeEqual(providedHash, this.mcpTokenHash)
  }

  /** Streamable HTTP `/mcp` handler (supports POST JSON-RPC, GET SSE notifications, DELETE session). */
  async handleHttp(request: IncomingMessage, response: ServerResponse, caller: McpCaller): Promise<void> {
    response.setHeader('Cache-Control', 'no-store')

    if (caller.listener === 'network') {
      if (!this.mcpTokenHash) {
        response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'Not Found' }))
        return
      }
      if (!this.checkBearerToken(request.headers.authorization)) {
        response.writeHead(401, {
          'Content-Type': 'application/json; charset=utf-8',
          'WWW-Authenticate': 'Bearer',
        })
        response.end(JSON.stringify({ error: 'Unauthorized' }))
        return
      }
    }

    const rawSessionId = typeof request.headers['mcp-session-id'] === 'string'
      ? request.headers['mcp-session-id'].trim()
      : ''

    if (request.method === 'DELETE') {
      if (!rawSessionId) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'Missing Mcp-Session-Id header' }))
        return
      }
      await this.deleteSession(rawSessionId)
      response.writeHead(204)
      response.end()
      return
    }

    if (request.method === 'GET') {
      const session = rawSessionId ? this.getSession(rawSessionId) : undefined
      if (!session) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'Valid Mcp-Session-Id header is required for GET /mcp SSE stream' }))
        return
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'Mcp-Session-Id': session.id,
      })
      this.sessions.attachSse(session, response)
      const ping = setInterval(() => {
        try { response.write(': ping\n\n') } catch {}
      }, 15_000)
      ping.unref()
      response.on('close', () => {
        clearInterval(ping)
        this.sessions.detachSse(session, response)
      })
      response.write(': connected\n\n')
      return
    }

    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'GET, POST, DELETE', 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: 'Method Not Allowed' }))
      return
    }

    // Read JSON body
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of request) {
      total += chunk.length
      if (total > 2 * 1024 * 1024) {
        response.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }))
        return
      }
      chunks.push(Buffer.from(chunk))
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }

    if (Array.isArray(parsed) && parsed.length === 0) {
      response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }))
      return
    }

    const abort = new AbortController()
    const onSocketClose = () => abort.abort()
    request.socket.once('close', onSocketClose)
    response.once('finish', () => request.socket?.off('close', onSocketClose))

    let explicitHolder: string | undefined
    try {
      explicitHolder = resolveHttpHolder(request.headers['x-boards-holder'], caller)
    } catch (error) {
      if (!(error instanceof HolderError)) throw error
      response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32602, message: error.message } }))
      return
    }

    const isInit = !Array.isArray(parsed) && Boolean(parsed && typeof parsed === 'object' && (parsed as { method?: unknown }).method === 'initialize')
    let session: McpSession | undefined
    if (isInit) {
      const clientInfo = ((parsed as { params?: { clientInfo?: { name?: string } } }).params?.clientInfo)
      session = this.createSession(explicitHolder, clientInfo?.name, { fromUnix: caller.listener === 'unix', owner: caller.owner })
    } else if (rawSessionId) {
      session = this.getSession(rawSessionId)
      if (!session) {
        response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unknown or expired MCP session' } }))
        return
      }
    } else {
      session = this.sessions.createStatelessSession(explicitHolder, caller.owner)
    }

    const sessionHeader: Record<string, string> = session.stateless ? {} : { 'Mcp-Session-Id': session.id }

    if (Array.isArray(parsed)) {
      const replies: JsonRpcResponse[] = []
      for (const item of parsed) {
        const reply = await this.handleMessage(item, session, abort.signal)
        if (reply) replies.push(reply)
      }
      if (replies.length === 0) {
        response.writeHead(202, sessionHeader)
        response.end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...sessionHeader })
      response.end(JSON.stringify(replies))
      return
    }

    const reply = await this.handleMessage(parsed, session, abort.signal)
    if (!reply) {
      response.writeHead(202, sessionHeader)
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...sessionHeader })
    response.end(JSON.stringify(reply))
  }
}
