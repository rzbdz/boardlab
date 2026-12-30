/**
 * Generic IPC bridge for out-of-process `console-backend` modules (e.g. console-serial-mux or third-party serial daemons).
 * Communicates over a module-owned Unix domain socket with HTTP JSON + SSE streaming, exposing BoardLab's ConsoleBackend interface.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import type { BoardEvent } from '../../shared/types.ts'
import type { ConsoleBackend, ConsoleSession } from '../console.ts'
import type { SerialAdapter } from '../hardware.ts'
import { parseOnlineEvent, parseSessionEvent } from './console-protocol.ts'

export class ConsoleBridgeError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
  }
}

export class ConsoleBackendBridge implements ConsoleBackend {
  private onlineAliases = new Set<string>()
  private lastSkippedAliases = 0
  private stopped = false
  private eventReq: ReturnType<typeof httpRequest> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    readonly moduleId: string,
    readonly socketPath: string,
    private readonly onEvent: (event: BoardEvent) => void,
  ) {}

  connect(): void {
    this.stopped = false
    this.connectEvents()
  }

  close(): void {
    this.stopped = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.eventReq?.destroy()
    this.eventReq = null
    this.onlineAliases.clear()
    this.lastSkippedAliases = 0
  }

  online(alias: string): boolean {
    return this.onlineAliases.has(alias)
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connectEvents()
    }, 1000)
    this.reconnectTimer.unref()
  }

  private connectEvents(): void {
    if (this.stopped) return
    this.eventReq?.destroy()
    const req = httpRequest({
      socketPath: this.socketPath,
      path: '/console/events',
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
    }, res => {
      if ((res.statusCode ?? 500) >= 400) {
        res.resume()
        this.scheduleReconnect()
        return
      }
      res.setEncoding('utf8')
      let buf = ''
      let eventName = 'message'
      let dataLines: string[] = []
      const flush = () => {
        if (!dataLines.length) { eventName = 'message'; return }
        const raw = dataLines.join('\n')
        dataLines = []
        const type = eventName
        eventName = 'message'
        try {
          const payload = JSON.parse(raw)
          if (type === 'online') {
            const online = parseOnlineEvent(payload)
            if (!online) return
            if (online.skipped !== this.lastSkippedAliases) {
              this.lastSkippedAliases = online.skipped
              if (online.skipped) console.error(`[modules] ${this.moduleId}: skipped ${online.skipped} online alias entries that are not non-empty strings`)
            }
            this.onlineAliases = new Set(online.aliases)
            this.onEvent({ type: 'changed', board: null })
          }
        } catch {}
      }
      res.on('data', chunk => {
        buf += chunk
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          const clean = line.replace(/\r$/, '')
          if (clean === '') flush()
          else if (clean.startsWith('event:')) eventName = clean.slice(6).trim()
          else if (clean.startsWith('data:')) dataLines.push(clean.slice(5).trimStart())
        }
      })
      res.on('end', () => this.scheduleReconnect())
      res.on('error', () => this.scheduleReconnect())
    })
    req.on('error', () => this.scheduleReconnect())
    req.end()
    this.eventReq = req
  }

  private requestJson<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
      const req = httpRequest({
        socketPath: this.socketPath,
        path,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) }
          : {},
      }, res => {
        const chunks: Buffer[] = []
        res.on('data', chunk => chunks.push(chunk as Buffer))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const status = res.statusCode ?? 500
          let parsed: any = null
          try { parsed = text ? JSON.parse(text) : {} } catch {}
          if (status >= 400) {
            reject(new ConsoleBridgeError(status, parsed?.error ?? (text || `控制台模块调用失败 (${status})`), parsed?.code))
            return
          }
          resolve((parsed ?? text) as T)
        })
      })
      req.setTimeout(timeoutMs, () => req.destroy(new Error('控制台模块请求超时')))
      req.on('error', err => reject(new ConsoleBridgeError(503, `控制台模块不可用：${err.message}`)))
      if (payload) req.write(payload)
      req.end()
    })
  }

  async start(adapter: SerialAdapter, alias: string): Promise<string> {
    const res = await this.requestJson<{ alias?: string }>('POST', '/console/start', { adapter, alias })
    const out = res.alias || alias
    this.onlineAliases.add(out)
    return out
  }

  async stop(alias: string): Promise<void> {
    await this.requestJson('POST', '/console/stop', { alias })
    this.onlineAliases.delete(alias)
  }

  async stopAll(): Promise<string[]> {
    const res = await this.requestJson<{ stopped?: string[] }>('POST', '/console/stop-all', {})
    this.onlineAliases.clear()
    return Array.isArray(res.stopped) ? res.stopped.map(String) : []
  }

  async gate(alias: string, gate: { token: string, note: string } | null): Promise<void> {
    await this.requestJson('POST', '/console/gate', { alias, gate })
  }

  open(alias: string, token?: string | null): Promise<ConsoleSession> {
    return new Promise((resolve, reject) => {
      const outputs = new Set<(data: Buffer) => void>()
      const closes = new Set<(reason: string) => void>()
      let settled = false
      let closed = false
      let history: string[] = []
      let hello = { alias, device: null as string | null, baud: 115200, transport: this.moduleId }

      const q = new URLSearchParams({ alias })
      if (token) q.set('token', token)

      const req = httpRequest({
        socketPath: this.socketPath,
        path: `/console/stream?${q.toString()}`,
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
      }, res => {
        if ((res.statusCode ?? 500) >= 400) {
          const chunks: Buffer[] = []
          res.on('data', c => chunks.push(c as Buffer))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let message = text || `打开串口失败 (${res.statusCode})`
            try { message = JSON.parse(text).error ?? message } catch {}
            if (!settled) { settled = true; reject(new Error(message)) }
          })
          return
        }

        const session: ConsoleSession = {
          get hello() { return hello },
          get history() { return history },
          send: (data: string | Uint8Array) => {
            if (closed) return
            const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
            void this.requestJson('POST', '/console/send', {
              alias,
              dataBase64: buf.toString('base64'),
              token: token ?? null,
            }).catch(() => {})
          },
          onOutput: (listener) => {
            outputs.add(listener)
            return () => outputs.delete(listener)
          },
          onClose: (listener) => { closes.add(listener) },
          close: () => {
            if (closed) return
            closed = true
            req.destroy()
          },
        }

        res.setEncoding('utf8')
        let buf = ''
        let eventName = 'message'
        let dataLines: string[] = []
        const flush = () => {
          if (!dataLines.length) { eventName = 'message'; return }
          const raw = dataLines.join('\n')
          dataLines = []
          const type = eventName
          eventName = 'message'
          try {
            const parsed = JSON.parse(raw)
            const event = parseSessionEvent(type, parsed, alias, this.moduleId)
            if (!event) return
            if (event.type === 'hello') {
              hello = event.value
            } else if (event.type === 'history') {
              history = event.value
              if (!settled) { settled = true; resolve(session) }
            } else if (event.type === 'output') {
              for (const fn of outputs) fn(event.value)
            } else if (event.type === 'closed') {
              if (!closed) {
                closed = true
                for (const fn of closes) fn(event.value)
              }
            }
          } catch {}
        }

        res.on('data', chunk => {
          buf += chunk
          const lines = buf.split('\n')
          buf = lines.pop() ?? ''
          for (const line of lines) {
            const clean = line.replace(/\r$/, '')
            if (clean === '') flush()
            else if (clean.startsWith('event:')) eventName = clean.slice(6).trim()
            else if (clean.startsWith('data:')) dataLines.push(clean.slice(5).trimStart())
          }
        })
        res.on('end', () => {
          if (!settled) { settled = true; resolve(session) }
          if (!closed) {
            closed = true
            for (const fn of closes) fn('closed')
          }
        })
        res.on('error', err => {
          if (!settled) { settled = true; reject(err) }
          else if (!closed) {
            closed = true
            for (const fn of closes) fn(err.message)
          }
        })
      })

      req.on('error', err => {
        if (!settled) { settled = true; reject(new Error(`控制台模块不可用：${err.message}`)) }
      })
      req.end()
    })
  }

  /** Proxy arbitrary HTTP/SSE request to the console module's own IPC server. */
  proxyHttp(clientReq: IncomingMessage, clientRes: ServerResponse, targetPath: string, callerHolder: string): void {
    const headers: Record<string, string | string[]> = { ...clientReq.headers, 'x-boards-holder': callerHolder }
    delete headers.host
    const upstream = httpRequest({
      socketPath: this.socketPath,
      path: targetPath,
      method: clientReq.method,
      headers,
    }, upRes => {
      clientRes.writeHead(upRes.statusCode ?? 502, upRes.headers)
      upRes.pipe(clientRes)
    })
    upstream.on('error', err => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
        clientRes.end(JSON.stringify({ error: `控制台模块不可用：${err.message}` }))
      } else {
        clientRes.end()
      }
    })
    clientRes.on('close', () => {
      if (!clientRes.writableEnded) upstream.destroy()
    })
    clientReq.pipe(upstream)
  }
}
