/**
 * Stdio MCP bridge (`boards mcp`): speaks newline-delimited JSON-RPC 2.0 on stdin/stdout
 * and forwards requests + SSE notifications over boardd's Unix socket `/mcp` endpoint.
 */
import { request as httpRequest, type ClientRequest } from 'node:http'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'

export interface McpStdioOptions {
  socketPath: string
  holder: string
  stdin?: Readable
  stdout?: Writable
  stderr?: Writable
}

function unixPostMcp(
  socketPath: string,
  holder: string,
  sessionId: string | null,
  body: string,
): Promise<{ status: number, sessionId: string | null, body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-boards-holder': holder,
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    const req = httpRequest({
      socketPath,
      method: 'POST',
      path: '/mcp',
      headers,
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        const nextSid = typeof res.headers['mcp-session-id'] === 'string'
          ? res.headers['mcp-session-id']
          : sessionId
        resolve({
          status: res.statusCode ?? 500,
          sessionId: nextSid,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('error', err => reject(err))
    req.end(body)
  })
}

function unixDeleteMcp(socketPath: string, holder: string, sessionId: string): Promise<void> {
  return new Promise(resolve => {
    const req = httpRequest({
      socketPath,
      method: 'DELETE',
      path: '/mcp',
      headers: {
        'x-boards-holder': holder,
        'Mcp-Session-Id': sessionId,
      },
    }, res => {
      res.resume()
      res.on('end', () => resolve())
    })
    req.on('error', () => resolve())
    req.end()
  })
}

export async function runMcpStdio(options: McpStdioOptions): Promise<void> {
  const input = options.stdin ?? process.stdin
  const output = options.stdout ?? process.stdout
  const errOut = options.stderr ?? process.stderr

  let sessionId: string | null = null
  let sseReq: ClientRequest | null = null
  let closed = false

  const writeLine = (text: string) => {
    if (closed) return
    output.write(text.endsWith('\n') ? text : `${text}\n`)
  }

  const startSse = (sid: string) => {
    if (closed || sseReq) return
    const req = httpRequest({
      socketPath: options.socketPath,
      method: 'GET',
      path: '/mcp',
      headers: {
        Accept: 'text/event-stream',
        'x-boards-holder': options.holder,
        'Mcp-Session-Id': sid,
      },
    }, res => {
      if (res.statusCode !== 200) {
        res.resume()
        return
      }
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buf += chunk
        let idx
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          const dataLines = block
            .split('\n')
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trim())
          if (dataLines.length > 0) {
            writeLine(dataLines.join('\n'))
          }
        }
      })
      res.on('end', () => { sseReq = null })
    })
    req.on('error', () => { sseReq = null })
    req.end()
    sseReq = req
  }

  const rl = createInterface({ input, crlfDelay: Infinity })
  let pending = Promise.resolve()

  const processLine = async (raw: string) => {
    const line = raw.trim()
    if (!line || closed) return

    let reqId: string | number | null | undefined
    try {
      const parsed = JSON.parse(line) as { id?: string | number | null }
      reqId = parsed?.id
    } catch {
      writeLine(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON on stdin' },
      }))
      return
    }

    try {
      const res = await unixPostMcp(options.socketPath, options.holder, sessionId, line)
      if (res.sessionId && res.sessionId !== sessionId) {
        sessionId = res.sessionId
        startSse(sessionId)
      }
      if (res.status !== 202 && res.body.trim()) {
        writeLine(res.body.trim())
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      const msg = code === 'ENOENT' || code === 'ECONNREFUSED'
        ? `boardd 未运行（无法连接 ${options.socketPath}）；请先启动 boardd`
        : (err instanceof Error ? err.message : String(err))
      if (reqId !== undefined) {
        writeLine(JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32000, message: msg },
        }))
      } else {
        errOut.write(`[boards mcp] ${msg}\n`)
      }
    }
  }

  await new Promise<void>(resolve => {
    const finish = async () => {
      if (closed) return
      closed = true
      try { sseReq?.destroy() } catch {}
      sseReq = null
      try { await pending } catch {}
      if (sessionId) {
        await unixDeleteMcp(options.socketPath, options.holder, sessionId)
      }
      resolve()
    }

    rl.on('line', line => {
      pending = pending.then(() => processLine(line))
    })
    rl.once('close', () => { void finish() })
    if (input === process.stdin) {
      process.once('SIGINT', () => { rl.close() })
      process.once('SIGTERM', () => { rl.close() })
    }
  })
}
