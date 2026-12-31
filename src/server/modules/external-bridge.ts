/**
 * Generic bridge between boardd and an out-of-process module exposing a local Unix HTTP IPC socket.
 * Lets any module register external boards, push SSE events, handle lock/control/console/download calls,
 * and serve module-specific HTTP proxy endpoints without coupling boardd core to module business logic.
 *
 * Events on `GET /events`: `changed`, `lease-granted` (`{ board, holder, token? }`, a holder promoted from the queue)
 * and `lease-stolen` (`{ board, from, by, reason }`). Each request carries the caller's plain holder and, for
 * operations under a lease, its `token`; for a module with `lease-tokens` boardd adds the token it keeps for a person
 * (`lease-tokens.ts`), and keeps the `token` of `lease-granted` to itself.
 */
import { request as httpRequest, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Board, BoardEvent, FastbootStatus, LockResult, SendResult } from '../../shared/types.ts'
import type { ConsoleSession } from '../console.ts'
import { parseExternalBoards } from './external-protocol.ts'
import type { ModuleLeaseTokens } from './lease-tokens.ts'

export class ExternalBridgeError extends Error {
  constructor(
    readonly code: 'not-found' | 'invalid' | 'locked' | 'forbidden' | 'conflict' | 'hardware',
    message: string,
  ) {
    super(message)
  }
}

const VALID_CODES = new Set(['not-found', 'invalid', 'locked', 'forbidden', 'conflict', 'hardware'])

function codeFromStatus(status: number, bodyCode?: unknown): ExternalBridgeError['code'] {
  if (typeof bodyCode === 'string' && VALID_CODES.has(bodyCode)) return bodyCode as ExternalBridgeError['code']
  if (status === 404) return 'not-found'
  if (status === 400) return 'invalid'
  if (status === 423) return 'locked'
  if (status === 403) return 'forbidden'
  if (status === 409) return 'conflict'
  return 'hardware'
}

export class ExternalBoardBridge {
  private cachedBoards: Board[] = []
  private stopped = false
  private sseReq: ClientRequest | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private syncInFlight: Promise<void> | null = null
  private lastSkipped = ''
  /** Syncs begun so far; numbers the board lists for the lease tokens. */
  private syncs = 0

  constructor(
    readonly moduleId: string,
    readonly socketPath: string,
    private readonly onEvent: (event: BoardEvent) => void,
    /** The lease tokens boardd keeps for this module, when it declares the `lease-tokens` capability. */
    private readonly tokens: ModuleLeaseTokens | null = null,
  ) {}

  get boards(): Board[] {
    return this.cachedBoards
  }

  start(): void {
    this.stopped = false
    void this.syncBoards()
    this.connectEvents()
  }

  stop(): void {
    this.stopped = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.sseReq) {
      this.sseReq.destroy()
      this.sseReq = null
    }
    const hadBoards = this.cachedBoards.length > 0
    this.cachedBoards = []
    this.lastSkipped = ''
    if (hadBoards) this.onEvent({ type: 'changed', board: null })
  }

  async syncBoards(): Promise<void> {
    if (this.stopped) return
    if (this.syncInFlight) return this.syncInFlight
    const sync = ++this.syncs
    this.syncInFlight = (async () => {
      try {
        const res = await this.callJson<unknown>('GET', '/boards', undefined, { timeoutMs: 8000 })
        if (this.stopped) return
        const snapshot = parseExternalBoards(res)
        if (snapshot === null) return
        this.reportSkipped(snapshot.skipped)
        const normalized: Board[] = snapshot.boards.map(board => ({
          ...board,
          remote: { ...board.remote!, moduleId: this.moduleId, peerLabel: board.remote!.peerLabel || this.moduleId },
        }))
        this.tokens?.observe(normalized, sync)
        const before = JSON.stringify(this.cachedBoards)
        const after = JSON.stringify(normalized)
        this.cachedBoards = normalized
        if (before !== after) this.onEvent({ type: 'changed', board: null })
      } catch {
        // Keep last snapshot until next event/sync or stop.
      } finally {
        this.syncInFlight = null
      }
    })()
    return this.syncInFlight
  }

  /** Reads the list after a change the caller made: a sync already running may have begun before it. */
  private async refresh(): Promise<void> {
    if (this.syncInFlight) await this.syncInFlight
    return this.syncBoards()
  }

  private leaseOf(board: string) {
    return this.cachedBoards.find(item => item.name === board)?.lease ?? null
  }

  /** The caller as the module gets it: a person without a token gets the token boardd keeps for its lease, if any. */
  private as<T extends { holder: string, token?: string | null }>(board: string, caller: T): T {
    return this.tokens ? this.tokens.caller(board, caller, this.leaseOf(board)) : caller
  }

  /** Logs the entries the module sent but boardd cannot use or show properly, once each time that list changes. */
  private reportSkipped(skipped: string[]): void {
    const key = skipped.join('\n')
    if (key === this.lastSkipped) return
    this.lastSkipped = key
    if (skipped.length) console.error(`[modules] ${this.moduleId}: external board entries skipped or shown as they are:\n  ${skipped.join('\n  ')}`)
  }

  private connectEvents(): void {
    if (this.stopped) return
    if (this.sseReq) {
      this.sseReq.destroy()
      this.sseReq = null
    }
    const req = httpRequest({ socketPath: this.socketPath, method: 'GET', path: '/events' }, response => {
      if (this.stopped) {
        response.destroy()
        return
      }
      if ((response.statusCode ?? 500) >= 400) {
        response.resume()
        this.scheduleReconnect()
        return
      }
      void this.syncBoards()
      let buffer = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        buffer += chunk
        let idx: number
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          const eventName = block.match(/^event: (.*)$/m)?.[1]?.trim()
          const dataLine = block.match(/^data: (.*)$/m)?.[1]
          if (!eventName || !dataLine) continue
          try {
            const payload = JSON.parse(dataLine)
            if (eventName === 'changed') {
              void this.syncBoards()
            } else if (eventName === 'lease-granted' && payload?.board && payload?.holder) {
              const board = String(payload.board)
              const holder = String(payload.holder)
              void this.refresh().then(() => {
                this.tokens?.promoted(board, holder, payload.token, this.leaseOf(board), this.syncs)
                // The token stays here: listeners of boardd's events get only the board and the holder.
                this.onEvent({ type: 'lease-granted', board, holder })
              })
            } else if (eventName === 'lease-stolen' && payload?.board) {
              void this.syncBoards().then(() => {
                this.onEvent({
                  type: 'lease-stolen',
                  board: String(payload.board),
                  from: String(payload.from ?? ''),
                  by: String(payload.by ?? ''),
                  reason: String(payload.reason ?? ''),
                })
              })
            }
          } catch {
            // Ignore malformed SSE frames
          }
        }
      })
      response.on('end', () => this.scheduleReconnect())
      response.on('error', () => this.scheduleReconnect())
    })
    req.on('error', () => this.scheduleReconnect())
    req.end()
    this.sseReq = req
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connectEvents()
    }, 1000)
    this.reconnectTimer.unref()
  }

  callJson<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    options: { holder?: string, signal?: AbortSignal, timeoutMs?: number } = {},
  ): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        socketPath: this.socketPath,
        method,
        path,
        signal: options.signal,
        headers: {
          ...(options.holder ? { 'x-boards-holder': options.holder } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
        },
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => {
          if (timer) clearTimeout(timer)
          const text = Buffer.concat(chunks).toString('utf8')
          const status = response.statusCode ?? 500
          if (status >= 400) {
            let parsed: { error?: string, code?: string } = {}
            try { parsed = JSON.parse(text) } catch {}
            return reject(new ExternalBridgeError(codeFromStatus(status, parsed.code), parsed.error ?? (text || `模块请求失败 (${status})`)))
          }
          if (!text.trim()) return resolve({} as T)
          try {
            resolve(JSON.parse(text) as T)
          } catch {
            resolve(text as T)
          }
        })
      })
      const timer = options.timeoutMs ? setTimeout(() => {
        req.destroy(new ExternalBridgeError('hardware', `模块 ${this.moduleId} 请求超时`))
      }, options.timeoutMs) : null
      req.on('error', err => {
        if (timer) clearTimeout(timer)
        if (err instanceof ExternalBridgeError) return reject(err)
        if ((err as Error).name === 'AbortError') return reject(new ExternalBridgeError('locked', '已停止排队'))
        reject(new ExternalBridgeError('hardware', `无法连接模块 ${this.moduleId}：${(err as Error).message}`))
      })
      if (payload) req.write(payload)
      req.end()
    })
  }

  async lock(board: string, holder: string, purpose: string, queue: 'none' | 'join' | 'wait', signal?: AbortSignal): Promise<LockResult> {
    const res = await this.callJson<LockResult>('POST', '/boards/lock', { board, holder, purpose, queue }, {
      holder,
      signal,
      timeoutMs: queue === 'wait' ? undefined : 30_000,
    })
    this.tokens?.granted(board, holder, res.lease, res.token, this.syncs)
    await this.refresh()
    return res
  }

  async unqueue(board: string, holder: string): Promise<void> {
    await this.callJson('POST', '/boards/unqueue', { board, holder }, { holder, timeoutMs: 15_000 })
    await this.refresh()
  }

  async unlock(board: string, given: { holder: string, token?: string | null }): Promise<void> {
    const caller = this.as(board, given)
    await this.callJson('POST', '/boards/unlock', { board, holder: caller.holder, token: caller.token ?? null }, { holder: caller.holder, timeoutMs: 15_000 })
    this.tokens?.released(board)
    await this.refresh()
  }

  async steal(board: string, holder: string, reason: string, purpose: string): Promise<LockResult> {
    const res = await this.callJson<LockResult>('POST', '/boards/steal', { board, holder, reason, purpose }, { holder, timeoutMs: 15_000 })
    this.tokens?.granted(board, holder, res.lease, res.token, this.syncs)
    await this.refresh()
    return res
  }

  async reset(board: string, given: { holder: string, token?: string | null }): Promise<void> {
    const caller = this.as(board, given)
    await this.callJson('POST', '/boards/reset', { board, holder: caller.holder, token: caller.token ?? null }, { holder: caller.holder, timeoutMs: 60_000 })
    await this.syncBoards()
  }

  async fastboot(board: string, given: { holder: string, token?: string | null }): Promise<void> {
    const caller = this.as(board, given)
    await this.callJson('POST', '/boards/fastboot', { board, holder: caller.holder, token: caller.token ?? null }, { holder: caller.holder, timeoutMs: 60_000 })
    await this.syncBoards()
  }

  fastbootStatus(board: string, die?: string): Promise<FastbootStatus> {
    const q = new URLSearchParams({ board, ...(die ? { die } : {}) })
    return this.callJson<FastbootStatus>('GET', `/boards/fastboot/status?${q.toString()}`, undefined, { timeoutMs: 15_000 })
  }

  async fastbootCommand(
    board: string,
    given: { holder: string, token?: string | null },
    input: { die?: string, action: 'erase' | 'reboot' | 'getvar', arg?: string },
  ): Promise<string> {
    const caller = this.as(board, given)
    const res = await this.callJson<{ output: string }>('POST', '/boards/fastboot/command', {
      board,
      holder: caller.holder,
      token: caller.token ?? null,
      ...input,
    }, { holder: caller.holder, timeoutMs: 120_000 })
    return res.output ?? ''
  }

  async log(board: string, die?: string, lines = 200): Promise<string[]> {
    const q = new URLSearchParams({ board, lines: String(lines), ...(die ? { die } : {}) })
    const res = await this.callJson<{ lines: string[] }>('GET', `/boards/log?${q.toString()}`, undefined, { timeoutMs: 15_000 })
    return Array.isArray(res.lines) ? res.lines : []
  }

  send(
    board: string,
    given: { holder: string, token?: string | null },
    input: { die?: string, text: string, newline?: boolean, wait?: string, timeoutMs?: number },
  ): Promise<SendResult> {
    const caller = this.as(board, given)
    const timeoutMs = Math.min((input.timeoutMs ?? 15_000) + 15_000, 320_000)
    return this.callJson<SendResult>('POST', '/boards/send', {
      board,
      holder: caller.holder,
      token: caller.token ?? null,
      ...input,
    }, { holder: caller.holder, timeoutMs })
  }

  async stage(
    board: string,
    given: { holder: string, token?: string | null },
    input: { die?: string, firmware: string, file?: { path: string, sha256: string } },
  ): Promise<string> {
    const caller = this.as(board, given)
    const res = await this.callJson<{ output: string }>('POST', '/boards/stage', {
      board,
      holder: caller.holder,
      token: caller.token ?? null,
      ...input,
    }, { holder: caller.holder, timeoutMs: 180_000 })
    await this.syncBoards()
    return res.output ?? ''
  }

  async boot(
    board: string,
    given: { holder: string, token?: string | null },
    input: { die?: string, files: Array<{ path: string, sha256: string, name: string }> },
  ): Promise<string> {
    const caller = this.as(board, given)
    const res = await this.callJson<{ output: string }>('POST', '/boards/boot', {
      board,
      holder: caller.holder,
      token: caller.token ?? null,
      ...input,
    }, { holder: caller.holder, timeoutMs: 600_000 })
    await this.syncBoards()
    return res.output ?? ''
  }

  /** Ask the module to drop one of its boards (for example a shared serial port that should no longer be exposed). */
  async remove(board: string, holder: string): Promise<void> {
    await this.callJson('POST', '/boards/remove', { board, holder }, { holder, timeoutMs: 30_000 })
    await this.syncBoards()
  }

  async flash(
    board: string,
    given: { holder: string, token?: string | null },
    input: { die?: string, partition: string, file: { path: string, sha256: string, name: string }, reboot?: boolean },
  ): Promise<string> {
    const caller = this.as(board, given)
    const res = await this.callJson<{ output: string }>('POST', '/boards/flash', {
      board,
      holder: caller.holder,
      token: caller.token ?? null,
      ...input,
    }, { holder: caller.holder, timeoutMs: 600_000 })
    await this.syncBoards()
    return res.output ?? ''
  }

  /** Open a read-only live console stream over the module IPC socket, wrapped as a ConsoleSession. */
  openConsole(board: string, die?: string): Promise<ConsoleSession> {
    const q = new URLSearchParams({ board, ...(die ? { die } : {}) })
    return new Promise((resolve, reject) => {
      const outputListeners = new Set<(data: Buffer) => void>()
      const closeListeners = new Set<(reason: string) => void>()
      let settled = false
      let closed = false
      const history: string[] = []

      const fireClose = (reason: string) => {
        if (closed) return
        closed = true
        for (const fn of closeListeners) fn(reason)
      }

      const req = httpRequest({ socketPath: this.socketPath, method: 'GET', path: `/boards/console?${q.toString()}` }, response => {
        const status = response.statusCode ?? 500
        if (status >= 400) {
          const chunks: Buffer[] = []
          response.on('data', c => chunks.push(c))
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let parsed: { error?: string, code?: string } = {}
            try { parsed = JSON.parse(text) } catch {}
            if (!settled) {
              settled = true
              reject(new ExternalBridgeError(codeFromStatus(status, parsed.code), parsed.error ?? (text || '打开远端串口失败')))
            }
          })
          return
        }

        const session: ConsoleSession = {
          hello: { alias: die ? `${board}-${die}` : board, device: null, baud: 115200, transport: `module:${this.moduleId}` },
          history,
          onOutput(listener) {
            outputListeners.add(listener)
            return () => outputListeners.delete(listener)
          },
          onClose(listener) {
            closeListeners.add(listener)
            return () => closeListeners.delete(listener)
          },
          send() {
            throw new Error('远端控制台流为只读，请通过 send 接口输入')
          },
          close() {
            req.destroy()
            fireClose('closed')
          },
        }

        let buffer = ''
        response.setEncoding('utf8')
        response.on('data', chunk => {
          buffer += chunk
          let idx: number
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 2)
            const eventName = block.match(/^event: (.*)$/m)?.[1]?.trim()
            const dataLine = block.match(/^data: (.*)$/m)?.[1]
            if (!eventName || !dataLine) continue
            try {
              const payload = JSON.parse(dataLine)
              if (eventName === 'history') {
                if (Array.isArray(payload)) history.push(...payload.map(String))
                if (!settled) {
                  settled = true
                  resolve(session)
                }
              } else if (eventName === 'output') {
                const buf = Buffer.from(String(payload), 'utf8')
                for (const fn of outputListeners) fn(buf)
              } else if (eventName === 'closed') {
                fireClose(String(payload ?? 'closed'))
              }
            } catch {}
          }
        })
        response.on('end', () => {
          if (!settled) {
            settled = true
            resolve(session)
          }
          fireClose('eof')
        })
        response.on('error', err => {
          if (!settled) {
            settled = true
            reject(new ExternalBridgeError('hardware', err.message))
          } else {
            fireClose(err.message)
          }
        })
      })
      req.on('error', err => {
        if (!settled) {
          settled = true
          reject(new ExternalBridgeError('hardware', `无法打开远端串口：${err.message}`))
        } else {
          fireClose(err.message)
        }
      })
      req.end()
    })
  }

  /** Transparently proxy an HTTP/SSE request from boardd's local web UI to the module's IPC socket. */
  proxyHttp(request: IncomingMessage, response: ServerResponse, targetPath: string, holder: string): void {
    const headers: Record<string, string | string[] | undefined> = {
      ...request.headers,
      'x-boards-holder': holder,
    }
    delete headers.host
    const upstream = httpRequest({
      socketPath: this.socketPath,
      method: request.method ?? 'GET',
      path: targetPath,
      headers,
    }, upRes => {
      response.writeHead(upRes.statusCode ?? 502, upRes.headers)
      upRes.pipe(response)
    })
    upstream.on('error', err => {
      if (!response.headersSent) {
        response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: `模块服务不可用：${err.message}` }))
      } else {
        response.end()
      }
    })
    response.on('close', () => {
      if (!response.writableEnded) upstream.destroy()
    })
    request.pipe(upstream)
  }
}
