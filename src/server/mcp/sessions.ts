import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { BoardService } from '../service.ts'
import { sessionHolder } from './identity.ts'
import { DEFAULT_PROTOCOL_VERSION, type McpSession } from './types.ts'

const DEFAULT_MAX_SESSIONS = 256
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_SSE_GRACE_MS = 5_000
export const MCP_SESSION_END_REASON = 'MCP 会话结束自动释放'

export type SessionEndReason = 'delete' | 'expired' | 'evicted' | 'close' | 'sse-closed'

export function tokenFor(session: McpSession, board: string): string | null {
  return session.tokens.get(board) ?? null
}

export function rememberToken(session: McpSession, board: string, token: string): void {
  session.tokens.set(board, token)
  session.queuedBoards.delete(board)
}

export function forgetToken(session: McpSession, board: string): void {
  session.tokens.delete(board)
}

export function rememberQueued(session: McpSession, board: string): void {
  session.queuedBoards.add(board)
}

export function forgetQueued(session: McpSession, board: string): void {
  session.queuedBoards.delete(board)
}

export function callerFor(session: McpSession, board: string): { holder: string, token: string | null } {
  return {
    holder: session.holder,
    token: tokenFor(session, board),
  }
}

export interface SessionStoreOptions {
  sseGraceMs?: number
  maxSessions?: number
}

export class SessionStore {
  private readonly sessions = new Map<string, McpSession>()
  private readonly sseGraceMs: number
  private readonly maxSessions: number

  constructor(
    private readonly service: BoardService,
    options: SessionStoreOptions = {},
  ) {
    this.sseGraceMs = options.sseGraceMs ?? DEFAULT_SSE_GRACE_MS
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS
  }

  private logReleaseError(holder: string, board: string, op: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[mcp] failed to ${op} ${board} for ${holder} on session end: ${msg}`)
  }

  private async releaseQueuedOrPromoted(
    board: string,
    holder: string,
    peerSessions: McpSession[],
  ): Promise<void> {
    const state = this.service.boards().find(b => b.name === board)
    if (!state) return
    if (state.waiters.some(w => w.holder === holder)) {
      if (peerSessions.some(s => s.queuedBoards.has(board))) {
        console.error(`[mcp] skipping unqueue of ${board} for shared holder ${holder}: another live session is also queued`)
        return
      }
      await this.service.unqueueTarget(board, holder)
      return
    }
    if (state.lease?.holder === holder) {
      if (peerSessions.length > 0) {
        console.error(`[mcp] skipping re-lock release of ${board} for shared holder ${holder}: another live session shares this holder`)
        return
      }
      const reissued = await this.service.lock(board, holder, MCP_SESSION_END_REASON, { queue: 'none' })
      if (reissued.token) {
        await this.service.unlockTarget(board, { holder, token: reissued.token }, MCP_SESSION_END_REASON)
      }
    }
  }

  private async endSession(session: McpSession, reason: SessionEndReason): Promise<void> {
    if (session.ended) return
    session.ended = true

    if (session.sseGraceTimer) {
      clearTimeout(session.sseGraceTimer)
      session.sseGraceTimer = undefined
    }
    for (const res of session.sseClients) {
      try { res.end() } catch {}
    }
    session.sseClients.clear()
    this.sessions.delete(session.id)

    const heldTokens = [...session.tokens.entries()]
    session.tokens.clear()
    const queuedBoards = [...session.queuedBoards]
    session.queuedBoards.clear()

    const peerSessions = reason === 'close'
      ? []
      : [...this.sessions.values()].filter(s => !s.ended && s.holder === session.holder)

    const releasedBoards = new Set<string>()
    const tasks: Promise<void>[] = []

    for (const [board, token] of heldTokens) {
      releasedBoards.add(board)
      tasks.push(
        this.service.unlockTarget(board, { holder: session.holder, token }, MCP_SESSION_END_REASON)
          .catch(err => this.logReleaseError(session.holder, board, 'unlock', err)),
      )
    }

    for (const board of queuedBoards) {
      if (releasedBoards.has(board)) continue
      tasks.push(
        this.releaseQueuedOrPromoted(board, session.holder, peerSessions)
          .catch(err => this.logReleaseError(session.holder, board, 'release queued', err)),
      )
    }

    await Promise.all(tasks)
  }

  private gcSessions(): void {
    const cutoff = Date.now() - SESSION_TTL_MS
    for (const session of [...this.sessions.values()]) {
      if (session.lastUsedAt < cutoff && session.sseClients.size === 0) {
        void this.endSession(session, 'expired')
      }
    }
    if (this.sessions.size >= this.maxSessions) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)
      const toEvict = this.sessions.size - this.maxSessions + 1
      let evicted = 0
      for (const s of oldest) {
        if (evicted >= toEvict) break
        if (s.sseClients.size === 0) {
          void this.endSession(s, 'evicted')
          evicted++
        }
      }
    }
  }

  createSession(holderHint?: string, clientName?: string, opts?: { fromUnix?: boolean, owner?: string }): McpSession {
    this.gcSessions()
    const id = randomUUID()
    const session: McpSession = {
      id,
      holder: sessionHolder(holderHint, id, clientName, opts?.owner),
      tokens: new Map(),
      queuedBoards: new Set(),
      initialized: false,
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      lastUsedAt: Date.now(),
      sseClients: new Set(),
      fromUnix: opts?.fromUnix ?? false,
    }
    this.sessions.set(id, session)
    return session
  }

  createStatelessSession(holderHint?: string, owner?: string): McpSession {
    const id = randomUUID()
    return {
      id,
      holder: sessionHolder(holderHint, id, 'stateless', owner),
      tokens: new Map(),
      queuedBoards: new Set(),
      initialized: true,
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      lastUsedAt: Date.now(),
      sseClients: new Set(),
      stateless: true,
    }
  }

  getSession(sessionId: string): McpSession | undefined {
    const s = this.sessions.get(sessionId)
    if (s) s.lastUsedAt = Date.now()
    return s
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    const s = this.sessions.get(sessionId)
    if (!s) return false
    await this.endSession(s, 'delete')
    return true
  }

  attachSse(session: McpSession, res: ServerResponse): void {
    if (session.ended) return
    if (session.sseGraceTimer) {
      clearTimeout(session.sseGraceTimer)
      session.sseGraceTimer = undefined
    }
    session.sseClients.add(res)
  }

  detachSse(session: McpSession, res: ServerResponse): void {
    session.sseClients.delete(res)
    if (session.ended || !session.fromUnix || session.sseClients.size > 0) return
    if (session.sseGraceTimer) clearTimeout(session.sseGraceTimer)
    session.sseGraceTimer = setTimeout(() => {
      session.sseGraceTimer = undefined
      if (!session.ended && session.sseClients.size === 0) {
        void this.endSession(session, 'sse-closed')
      }
    }, this.sseGraceMs)
    session.sseGraceTimer.unref()
  }

  values(): IterableIterator<McpSession> {
    return this.sessions.values()
  }

  async close(): Promise<void> {
    await Promise.all([...this.sessions.values()].map(session => this.endSession(session, 'close')))
    this.sessions.clear()
  }
}
