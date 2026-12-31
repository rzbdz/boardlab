/** HTTP API on 127.0.0.1 for the web page and on a Unix socket for the CLI and DSH plugin. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmodSync, createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { HolderError, isHolder, normalizeHolder } from '../shared/holder.ts'
import type { BoardEvent } from '../shared/types.ts'
import { createFrontends, type BuiltinPageInput } from './frontends.ts'
import { BoardMcpServer } from './mcp/http-transport.ts'
import type { BoardMcpServerOptions } from './mcp/types.ts'
import { BoardError, stripAnsi, type BoardService } from './service.ts'
import { BOOT_ID } from './modern-bff.ts'
import { modernCompatGet, modernCompatPost, modernLogLines, modernLogMeta } from './modern-compat.ts'

const STATUS: Record<BoardError['code'], number> = { 'not-found': 404, invalid: 400, locked: 423, forbidden: 403, conflict: 409, hardware: 502 }
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
  '.woff2': 'font/woff2',
}
const HOLDER_HEADER = 'x-boards-holder'
const USER_HEADER = 'x-boards-user'
const BAD_TARGET = { error: '请求地址不合法' }

export interface ServeOptions {
  port: number
  hosts?: string[]
  /** Public origin used by a reverse proxy for Host and Origin validation. */
  origin?: string
  /** URL path prefix mounted by a reverse proxy, without a trailing slash. */
  basePath?: string
  socketPath: string
  uiDir: string | null
  /** Bundled pages boardd can serve, e.g. SimpleUI and Modern in the private release. */
  builtins?: BuiltinPageInput[]
  frontend?: string
  mcpToken?: string
  mcpOptions?: BoardMcpServerOptions
  /** Optional extra API handler (used only by offline preview server for /api/preview/debug/*). */
  extraHandler?: (request: IncomingMessage, response: ServerResponse, caller: { holder: string, local: boolean }) => Promise<boolean> | boolean
}

type Caller = { holder: string, local: boolean }
type Handler = (input: { body: any, query: URLSearchParams, caller: Caller, request: IncomingMessage, response: ServerResponse }) => unknown

/**
 * The base path in the percent-encoded form request paths arrive in, without a trailing slash; `''` and `/` mean none.
 * Dot segments are refused before parsing because the URL parser would resolve them, `%2e` included.
 */
export function normalizeBasePath(value = ''): string {
  if (!value || value === '/') return ''
  if (!value.startsWith('/') || /[?#\\\s]/.test(value) || value.includes('//')) throw new Error('base path 必须是以 / 开头的 URL 路径，不能含有 ?、#、\\、空白或 //')
  const trimmed = value.replace(/\/$/, '')
  if (trimmed.split('/').slice(1).some(part => /^(?:\.|%2e){1,2}$/i.test(part))) throw new Error('base path 不能含有 . 或 .. 路径段')
  return new URL(trimmed, 'http://boardd').pathname
}

/**
 * The request target as a URL on boardd, or `null` when it is not a path (`*`, absolute or authority form) or does
 * not parse. The target is appended to the origin rather than resolved against it, which would read `//x/…` as host `x`.
 */
function requestUrl(request: IncomingMessage): URL | null {
  const target = request.url ?? '/'
  if (!target.startsWith('/')) return null
  try { return new URL(`http://boardd${target}`) } catch { return null }
}

function originHosts(origin: string | undefined, port: number): string[] {
  if (!origin) return []
  let parsed: URL
  try { parsed = new URL(origin) } catch { throw new Error('--origin 必须是完整的 http 或 https URL') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('--origin 只能包含协议、主机和可选端口')
  }
  return [...new Set([parsed.host, `${parsed.hostname}:${port}`])]
}

export function createApi(service: BoardService, basePath = '', compat: { modern?: boolean } = {}): (request: IncomingMessage, response: ServerResponse, caller: Caller) => Promise<void> {
  const token = (body: any) => typeof body?.token === 'string' ? body.token : null
  const who = (caller: Caller, body: any) => ({ holder: caller.holder, token: token(body) })
  const routes: Record<string, Handler> = {
    'GET /api/state': ({ caller }) => service.state(caller.holder),
    'GET /api/board': ({ query }) => service.detail(required(query.get('name'), 'name')),
    'GET /api/history': ({ query }) => service.history(query.has('limit') ? Number(query.get('limit')) : undefined),
    'GET /api/runs': ({ query }) => ({ runs: service.runs(Number(query.get('limit') ?? 100)) }),
    'GET /api/run': ({ query }) => {
      const run = service.getRun(required(query.get('id'), 'id'))
      if (!run) throw new BoardError('not-found', '没有这次运行')
      return run
    },
    'POST /api/runs/cancel': ({ body, caller }) => { service.cancelRun(required(body.id, 'id'), caller.holder); return { ok: true } },
    'GET /api/targets': async () => ({ targets: await service.targets() }),
    'GET /api/target': ({ query }) => service.target(required(query.get('name'), 'name')),
    'GET /api/lease': async ({ query }) => ({ lease: await service.leaseState(required(query.get('board'), 'board')) }),
    'GET /api/scan': ({ query }) => service.scan(required(query.get('id'), 'id')),
    'GET /api/scan/evidence': ({ query }) => service.evidence(required(query.get('id'), 'id')),
    'GET /api/log': async ({ query }) => ({ lines: (await service.log(required(query.get('board'), 'board'), query.get('die') ?? undefined, Number(query.get('lines') ?? 200))).map(stripAnsi) }),
    'GET /api/export.toml': ({ response }) => { response.setHeader('Content-Type', 'text/plain; charset=utf-8'); return service.exportToml() },
    'POST /api/lock': ({ body, caller, request }) => {
      const abort = new AbortController()
      request.socket.once('close', () => abort.abort())
      return service.lock(required(body.board, 'board'), caller.holder, String(body.purpose ?? ''), { queue: body.queue === 'join' || body.queue === 'wait' ? body.queue : 'none', signal: abort.signal })
    },
    'POST /api/unlock': async ({ body, caller }) => { await service.unlockTarget(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'POST /api/unqueue': async ({ body, caller }) => { await service.unqueueTarget(required(body.board, 'board'), caller.holder); return { ok: true } },
    'POST /api/steal': ({ body, caller }) => service.stealTarget(required(body.board, 'board'), caller.holder, String(body.reason ?? '')),
    'POST /api/reset': async ({ body, caller }) => { await service.reset(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'POST /api/fastboot': async ({ body, caller }) => { await service.fastboot(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'GET /api/fastboot/status': ({ query }) => service.fastbootStatus(required(query.get('board'), 'board'), query.get('die') ?? undefined),
    'POST /api/fastboot/command': async ({ body, caller }) => {
      const action = required(body.action, 'action')
      if (action !== 'erase' && action !== 'reboot' && action !== 'getvar') {
        throw new BoardError('invalid', `不支持的 fastboot 命令：${action}`)
      }
      return {
        output: await service.fastbootCommand(required(body.board, 'board'), who(caller, body), {
          die: typeof body.die === 'string' ? body.die : undefined,
          action,
          arg: typeof body.arg === 'string' ? body.arg : undefined,
        }),
      }
    },
    'POST /api/flash': async ({ body, caller }) => ({
      output: await service.flash(required(body.board, 'board'), who(caller, body), {
        die: typeof body.die === 'string' ? body.die : undefined,
        partition: required(body.partition, 'partition'),
        file: required(body.file, 'file'),
        reboot: body.reboot === true,
      }),
    }),
    'POST /api/send': ({ body, caller }) => service.send(required(body.board, 'board'), who(caller, body), { die: body.die, text: String(body.text ?? ''), newline: body.newline, wait: body.wait, timeoutMs: body.timeoutMs, interactive: body.interactive === true }),
    'POST /api/stage': async ({ body, caller }) => ({ output: await service.stage(required(body.board, 'board'), who(caller, body), { die: body.die, firmware: required(body.firmware, 'firmware') }) }),
    'POST /api/boot': async ({ body, caller }) => {
      if (!Array.isArray(body.files) || body.files.some((file: unknown) => typeof file !== 'string')) throw new BoardError('invalid', 'files 要是文件路径数组')
      return { output: await service.boot(required(body.board, 'board'), who(caller, body), { die: body.die, files: body.files }) }
    },
    'POST /api/scan': ({ body, caller }) => service.startScan(caller.holder, { slots: body.slots, boards: body.boards, confirmed: body.confirmed === true }),
    'POST /api/scan/cancel': ({ body, caller }) => { service.cancelScan(caller.holder, required(body.id, 'id')); return { ok: true } },
    'POST /api/proposals': async ({ body, caller }) => { await service.resolveProposals(caller.holder, body.ids ?? [], body.decision === 'apply' ? 'apply' : 'reject', body.names && typeof body.names === 'object' ? body.names : {}); return { ok: true } },
    'POST /api/slots': ({ body, caller }) => service.saveSlot(caller.holder, {
      slot: Number(body.slot),
      module: required(body.module, 'module'),
      label: typeof body.label === 'string' ? body.label : null,
      config: body.config && typeof body.config === 'object' ? body.config : {},
    }),
    'POST /api/slots/remove': ({ body, caller }) => { service.removeSlot(caller.holder, Number(body.slot)); return { ok: true } },
    'POST /api/boards/add': ({ body, caller }) => { service.addBoard(caller.holder, body); return { ok: true } },
    'POST /api/boards/remove': async ({ body, caller }) => { await service.removeBoard(caller.holder, required(body.name, 'name')); return { ok: true } },
    'POST /api/board': ({ body, caller }) => { service.updateBoard(caller.holder, required(body.name, 'name'), { notes: body.notes, slot: body.slot }); return { ok: true } },
    'GET /api/settings/module-sync': () => service.moduleSyncSettings(),
    'POST /api/settings/module-sync': ({ body, caller }) => service.configureModuleSync(caller.holder, {
      enabled: body.enabled,
      intervalMinutes: body.intervalMinutes,
    }),
    'GET /api/updates': () => service.updatesSummary(),
    'POST /api/updates/check': ({ body, caller }) => service.checkUpdates(caller.holder, {
      syncSources: body?.syncSources !== false,
    }),
    'POST /api/updates/channel': ({ body, caller }) => service.setUpdateChannel(caller.holder, body.channel),
    'POST /api/updates/ignore': ({ body, caller }) => service.ignoreUpdates(caller.holder, {
      scope: body.scope,
      id: typeof body.id === 'string' ? body.id : undefined,
      version: typeof body.version === 'string' ? body.version : undefined,
    }),
    'POST /api/updates/upgrade': ({ body, caller }) => service.upgradeBoardlab(caller.holder, {
      channel: body?.channel === 'stable' || body?.channel === 'preview' ? body.channel : undefined,
    }),
    'GET /api/modules': () => ({ modules: service.modules() }),
    'GET /api/modules/requests': ({ caller }) => ({ requests: service.pendingModuleRequests(caller.holder) }),
    'POST /api/modules/requests/answer': ({ body, caller }) => {
      if (typeof body.answer !== 'string') throw new BoardError('invalid', 'answer 要是字符串')
      return service.answerModuleRequest(caller.holder, required(body.id, 'id'), body.answer)
    },
    'POST /api/modules/requests/cancel': ({ body, caller }) => service.cancelModuleRequest(caller.holder, required(body.id, 'id')),
    'GET /api/module': ({ query }) => service.module(required(query.get('id'), 'id')),
    'POST /api/modules/toggle': ({ body, caller }) => service.toggleModule(caller.holder, required(body.id, 'id'), typeof body.enabled === 'boolean' ? body.enabled : undefined),
    'GET /api/modules/config': ({ query }) => service.moduleConfig(required(query.get('id'), 'id')),
    'POST /api/modules/config': ({ body, caller }) => service.saveModuleConfig(caller.holder, required(body.id, 'id'), body.config ?? {}),
    'POST /api/modules/action': ({ body, caller }) => service.runModuleAction(caller.holder, required(body.id, 'id'), required(body.action, 'action'), body.params ?? {}),
    'GET /api/modules/sources': () => ({ sources: service.moduleSources() }),
    'POST /api/modules/sources': ({ body, caller }) => service.saveModuleSource(caller.holder, {
      id: typeof body.id === 'string' ? body.id : undefined,
      name: required(body.name, 'name'),
      url: required(body.url, 'url'),
      token: typeof body.token === 'string' ? body.token : (body.token === null ? null : undefined),
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      insecureTls: typeof body.insecureTls === 'boolean' ? body.insecureTls : undefined,
    }),
    'POST /api/modules/sources/remove': ({ body, caller }) => { service.removeModuleSource(caller.holder, required(body.id, 'id')); return { ok: true } },
    'POST /api/modules/sources/sync': ({ body, caller }) => service.syncModuleSources(caller.holder, typeof body.id === 'string' && body.id ? body.id : undefined),
    'GET /api/modules/market': async ({ query }) => ({ modules: await service.moduleMarket(query.get('refresh') === '1') }),
    'POST /api/modules/local/inspect': ({ body }) => service.inspectLocalModule(required(body.path, 'path')),
    'POST /api/modules/install': ({ body, caller }) => service.installModule(caller.holder, {
      id: typeof body.id === 'string' ? body.id : undefined,
      sourceId: typeof body.sourceId === 'string' ? body.sourceId : undefined,
      version: typeof body.version === 'string' ? body.version : undefined,
      localPath: typeof body.localPath === 'string' ? body.localPath : undefined,
      mode: body.mode === 'copy' ? 'copy' : 'link',
    }),
    'POST /api/modules/uninstall': ({ body, caller }) => { service.uninstallModule(caller.holder, required(body.id, 'id')); return { ok: true } },
    'POST /api/modules/reload': ({ body, caller }) => service.reloadModule(caller.holder, required(body.id, 'id')),
    'POST /api/modules/file/upload': ({ body, caller }) => service.uploadModuleFile(
      caller.holder,
      required(body.id, 'id'),
      required(body.key, 'key'),
      required(body.filename, 'filename'),
      required(body.contentBase64, 'contentBase64'),
    ),
    'POST /api/modules/file/restore': ({ body, caller }) => service.restoreModuleFile(
      caller.holder,
      required(body.id, 'id'),
      required(body.key, 'key'),
    ),
  }

  return async (request, response, caller) => {
    const rawUrl = requestUrl(request)
    if (!rawUrl) return send(response, 400, BAD_TARGET)
    const pathname = basePath
      ? rawUrl.pathname === basePath || rawUrl.pathname.startsWith(`${basePath}/`) ? rawUrl.pathname.slice(basePath.length) || '/' : null
      : rawUrl.pathname
    if (!pathname) return send(response, 404, { error: '没有这个地址' })
    const url = new URL(rawUrl)
    url.pathname = pathname
    if (request.method === 'GET' && url.pathname === '/api/events') {
      return compat.modern ? streamModernEvents(service, response) : streamEvents(service, response)
    }
    if (request.method === 'GET' && url.pathname === '/api/console') {
      return compat.modern ? streamModernConsole(service, url.searchParams, request, response) : streamConsole(service, url.searchParams, request, response)
    }
    if (compat.modern && request.method === 'GET' && url.pathname === '/api/logs/tail') {
      return streamModernLogsTail(service, url.searchParams, response)
    }
    if (request.method === 'POST' && (url.pathname === '/api/flash/upload' || url.pathname === '/api/boot/upload')) {
      return handleBinaryUpload(service, url.pathname === '/api/flash/upload' ? 'flash' : 'boot', url.searchParams, caller, request, response)
    }
    const modUiMatch = url.pathname.match(/^\/api\/modules\/([^/]+)\/ui\/(.*)$/)
    const modProxyMatch = url.pathname.match(/^\/api\/modules\/([^/]+)\/proxy(\/.*)?$/)
    let modId = ''
    try { modId = decodeURIComponent((modUiMatch ?? modProxyMatch)?.[1] ?? '') } catch { return send(response, 400, { error: '非法路径编码' }) }
    if (request.method === 'GET' && modUiMatch) {
      return serveModuleUi(service, modId, modUiMatch[2] || 'index.html', response)
    }
    if (modProxyMatch) {
      const bridge = service.modulesManager.getProxyBridge(modId)
      if (!bridge) return void send(response, 503, { error: `模块 ${modId} 未就绪或未启用` })
      const targetPath = `${modProxyMatch[2] || '/'}${url.search}`
      return void bridge.proxyHttp(request, response, targetPath, caller.holder)
    }
    const route = routes[`${request.method} ${url.pathname}`]
    response.setHeader('Cache-Control', 'no-store')
    if (request.method === 'GET') {
      let compatibility: unknown
      try {
        compatibility = await modernCompatGet(url.pathname, url.searchParams, service, { holder: caller.holder, modern: compat.modern, routes: Object.keys(routes) })
      } catch (error) {
        if (error instanceof BoardError) return void send(response, STATUS[error.code], { error: error.message, code: error.code })
        return void send(response, 500, { error: (error as Error).message })
      }
      if (compatibility !== undefined) {
        if (typeof compatibility === 'string') { response.setHeader('Content-Type', 'text/plain; charset=utf-8'); response.end(compatibility) }
        else send(response, 200, compatibility)
        return
      }
    }
    if (!route && compat.modern && request.method === 'POST') {
      try {
        const body = await readJson(request)
        const accepted = await modernCompatPost(url.pathname, body, { holder: caller.holder, token: typeof body?.token === 'string' ? body.token : null }, service)
        if (accepted !== undefined) return void send(response, 200, accepted)
        return void send(response, 404, { error: '没有这个接口' })
      } catch (error) {
        if (error instanceof BoardError) return void send(response, STATUS[error.code], { error: error.message, code: error.code })
        return void send(response, 500, { error: (error as Error).message })
      }
    }
    if (!route) return void send(response, 404, { error: '没有这个接口' })
    try {
      const maxBytes = url.pathname === '/api/modules/file/upload' ? 64 * 1024 * 1024 : 1024 * 1024
      const body = request.method === 'POST' ? await readJson(request, maxBytes) : {}
      const result = await route({ body, query: url.searchParams, caller, request, response })
      if (typeof result === 'string') response.end(result)
      else send(response, 200, result ?? { ok: true })
    } catch (error) {
      if (error instanceof BoardError) send(response, STATUS[error.code], { error: error.message, code: error.code })
      else send(response, 500, { error: (error as Error).message })
    }
  }
}

function required(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new BoardError('invalid', `缺少参数 ${name}`)
  return value
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) { response.end(); return }
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage, maxBytes = 1024 * 1024): Promise<any> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) throw new BoardError('invalid', '请求太大')
    chunks.push(chunk)
  }
  if (!size) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new BoardError('invalid', '请求不是合法 JSON') }
}

function sse(response: ServerResponse) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
  const ping = setInterval(() => response.write(': ping\n\n'), 15000)
  response.on('close', () => clearInterval(ping))
  return (event: string, data: unknown) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function streamEvents(service: BoardService, response: ServerResponse) {
  const write = sse(response)
  const listener = (event: BoardEvent) => write(event.type, event)
  service.events.on('event', listener)
  response.on('close', () => service.events.off('event', listener))
  write('hello', { ok: true })
}

/** Read-only console stream. Input always goes through /api/send under a lease. Pass raw=1 to preserve ANSI codes. */
async function streamConsole(service: BoardService, query: URLSearchParams, _request: IncomingMessage, response: ServerResponse) {
  let session
  try { session = await service.openConsole(query.get('board') ?? '', query.get('die') ?? undefined) }
  catch (error) { return send(response, error instanceof BoardError ? STATUS[error.code] : 502, { error: (error as Error).message }) }
  const raw = query.get('raw') === '1' || query.get('raw') === 'true'
  const format = (text: string) => (raw ? text : stripAnsi(text))
  const write = sse(response)
  write('history', session.history.slice(-500).map(format))
  const decoder = new TextDecoder()
  session.onOutput(data => write('output', format(decoder.decode(data, { stream: true }))))
  session.onClose(reason => { write('closed', reason); response.end() })
  response.on('close', () => session.close())
}

/** Events in the shape the Modern page listens for: a `hello` with this process's boot id, then each board change. */
function streamModernEvents(service: BoardService, response: ServerResponse) {
  const write = sse(response)
  const listener = (event: BoardEvent) => write(event.type, event)
  service.events.on('event', listener)
  response.on('close', () => service.events.off('event', listener))
  write('hello', { boot: BOOT_ID })
}

/** Console stream for the Modern page: the same session as mainline, with the hello/place framing its viewer expects. */
async function streamModernConsole(service: BoardService, query: URLSearchParams, _request: IncomingMessage, response: ServerResponse) {
  let session
  try { session = await service.openConsole(query.get('board') ?? '', query.get('die') ?? undefined) }
  catch (error) { return send(response, error instanceof BoardError ? STATUS[error.code] : 502, { error: (error as Error).message }) }
  const format = (text: string) => stripAnsi(text)
  const write = sse(response)
  const epoch = `${query.get("board") ?? ""}:${query.get("die") ?? "die0"}:${BOOT_ID}`
  write('hello', { boot: BOOT_ID, stamp: null })
  write('place', { epoch, at: 0, lost: 0 })
  const history = session.history.slice(-500).map(format)
  write('history', history)
  const decoder = new TextDecoder()
  session.onOutput(data => write('output', format(decoder.decode(data, { stream: true }))))
  session.onClose(reason => { write('closed', reason); response.end() })
  response.on('close', () => session.close())
}

/** Log tail stream: the page asks for a board's log from `fromLine` on; mainline keeps the console's latest lines, so
 * one `hello` with the log's size and one `lines` event with what lies after `fromLine` (no live tail: the log page
 * reads new lines from `/api/logs`). */
async function streamModernLogsTail(service: BoardService, query: URLSearchParams, response: ServerResponse) {
  const board = query.get('board') ?? ''
  const lines = board ? await modernLogLines(service, board, query.get('die')) : []
  const meta = modernLogMeta(lines)
  const write = sse(response)
  write('hello', meta)
  const fromLine = Math.max(0, Math.floor(Number(query.get('fromLine') ?? 0)) || 0)
  if (fromLine < lines.length) {
    const kept = lines.slice(fromLine)
    write('lines', {
      lines: kept,
      matched: kept.length,
      truncated: false,
      ...meta,
      positions: kept.map((_, index) => `line:${fromLine + index}`),
      numbers: kept.map((_, index) => fromLine + index),
    })
  }
}

function serveStatic(uiDir: string, pathname: string, response: ServerResponse): boolean {
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { send(response, 400, { error: 'bad path' }); return true }
  const file = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const root = resolve(uiDir)
  const target = resolve(root, file)
  if ((target !== root && !target.startsWith(root + sep)) || !existsSync(target) || !statSync(target).isFile()) return false
  response.writeHead(200, { 'Content-Type': MIME[extname(target)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  response.end(readFileSync(target))
  return true
}

function serveModuleUi(service: BoardService, modId: string, relPath: string, response: ServerResponse) {
  const mod = service.modulesManager.get(modId)
  if (!mod || !mod.enabled) return send(response, 404, { error: `模块 ${modId} 未安装或未启用` })
  const modDir = service.modulesManager.getModuleDir(modId)
  if (!modDir) return send(response, 404, { error: '模块目录不存在' })
  let decodedRel: string
  try { decodedRel = decodeURIComponent(relPath) } catch { return send(response, 400, { error: '非法路径编码' }) }
  const cleanRel = decodedRel.replace(/^\/+/, '') || 'index.html'
  if (cleanRel.includes('..') || cleanRel.includes('\0') || cleanRel.includes('\\')) return send(response, 403, { error: '非法路径' })
  const uiRoot = resolve(realpathSync(modDir), 'ui')
  if (!existsSync(uiRoot)) return send(response, 404, { error: '模块未提供 UI 目录' })
  const rootReal = realpathSync(uiRoot)
  const target = resolve(rootReal, cleanRel)
  if (!target.startsWith(`${rootReal}/`) || !existsSync(target)) return send(response, 404, { error: '模块页面文件不存在' })
  const targetReal = realpathSync(target)
  if (!targetReal.startsWith(`${rootReal}/`)) return send(response, 403, { error: '非法路径' })
  response.writeHead(200, { 'Content-Type': MIME[extname(targetReal)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  response.end(readFileSync(targetReal))
}

async function handleBinaryUpload(
  service: BoardService,
  kind: 'flash' | 'boot',
  query: URLSearchParams,
  caller: Caller,
  request: IncomingMessage,
  response: ServerResponse,
) {
  response.setHeader('Cache-Control', 'no-store')
  const tempDir = mkdtempSync(join(tmpdir(), 'boards-upload-'))
  try {
    const board = required(query.get('board'), 'board')
    const die = query.get('die') || undefined
    const rawName = query.get('filename') || (kind === 'flash' ? 'image.bin' : 'Image.itb')
    const safeName = basename(rawName).replace(/[^A-Za-z0-9._-]/g, '_') || 'image.bin'
    const filePath = join(tempDir, safeName)
    await pipeline(request, createWriteStream(filePath, { mode: 0o600 }))
    const token = typeof request.headers['x-boards-token'] === 'string' ? request.headers['x-boards-token'] : null
    const who = { holder: caller.holder, token }
    let output: string
    if (kind === 'flash') {
      const partition = required(query.get('partition'), 'partition')
      const reboot = query.get('reboot') === '1' || query.get('reboot') === 'true'
      output = await service.flash(board, who, { die, partition, file: filePath, reboot })
    } else {
      output = await service.boot(board, who, { die, files: [filePath] })
    }
    send(response, 200, { output })
  } catch (error) {
    if (error instanceof BoardError) send(response, STATUS[error.code], { error: error.message, code: error.code })
    else send(response, 500, { error: (error as Error).message })
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

/** The page always listens on loopback; extra hosts (such as a Tailscale address) are opt-in. */
export async function serve(service: BoardService, options: ServeOptions): Promise<{ http: Server[], unix: Server, mcp: BoardMcpServer, close(): Promise<void> }> {
  const basePath = normalizeBasePath(options.basePath)
  const frontends = createFrontends(service, options.uiDir, options.frontend, { builtins: options.builtins })
  // The Modern page speaks better-boardlab's wire shapes: the HTTP API reshapes mainline's answers for it. The CLI's
  // Unix socket keeps mainline's own shapes. Which page is served follows the saved choice, not only startup flags.
  const modernActive = () => frontends.currentPage()?.id === 'modern'
  const modernApi = createApi(service, basePath, { modern: true })
  const plainApi = createApi(service, basePath, { modern: false })
  const api = (request: IncomingMessage, response: ServerResponse, caller: Caller) =>
    (modernActive() ? modernApi : plainApi)(request, response, caller)
  const unixApi = createApi(service, '', { modern: false })
  const mcp = new BoardMcpServer(service, service.mcpToolAdapter(), {
    ...options.mcpOptions,
    mcpToken: options.mcpToken ?? options.mcpOptions?.mcpToken,
  })
  const osUser = userInfo().username
  const human = `user:${osUser}`
  const hosts = [...new Set(['127.0.0.1', ...(options.hosts ?? [])])]
  const allowed = new Set([...[...hosts, 'localhost'].map(host => `${host}:${options.port}`), ...originHosts(options.origin, options.port)])
  const isLoopbackHost = (host: string) => host === '127.0.0.1' || host === '::1' || host === 'localhost'
  // --origin and --base-path mean a reverse proxy on this machine forwards outside requests to a TCP listener, often
  // with Host rewritten, so boardd cannot tell them from local ones: every TCP listener then counts as a network one
  // (/mcp needs the token, no assumed owner). Local agents keep the Unix socket and `boards mcp`.
  const behindProxy = Boolean(options.origin || basePath)
  const listenerKind = (host: string): 'loopback' | 'network' => !behindProxy && isLoopbackHost(host) ? 'loopback' : 'network'

  const handleFor = (listener: 'loopback' | 'network') => async (request: IncomingMessage, response: ServerResponse) => {
    // Refuse rebinding hosts and cross-site writes.
    if (!allowed.has(request.headers.host ?? '')) return send(response, 403, { error: '不接受这个地址的访问' })
    const origin = request.headers.origin
    if (request.method !== 'GET' && origin && !allowed.has(origin.replace(/^https?:\/\//, ''))) return send(response, 403, { error: '拒绝跨站请求' })
    const url = requestUrl(request)
    if (!url) return send(response, 400, BAD_TARGET)
    const rawPathname = url.pathname
    if (basePath && rawPathname === basePath) {
      response.writeHead(308, { Location: `${basePath}/` })
      response.end()
      return
    }
    const pathname = basePath
      ? rawPathname === basePath || rawPathname.startsWith(`${basePath}/`) ? rawPathname.slice(basePath.length) || '/' : null
      : rawPathname
    if (!pathname) return send(response, 404, { error: '没有这个地址' })
    // People on the page name themselves so several of them can queue for one board; the default is the local user.
    const given = String(request.headers[USER_HEADER] ?? '')
    const name = /^[A-Za-z0-9_.@-]{1,40}$/.test(given) && isHolder(`user:${given}`) ? given : null
    const holder = name ? `user:${name}` : human
    if (pathname === '/mcp') {
      // An agent's owner is the person it names; only loopback may assume the user running boardd.
      const owner = name ?? (listener === 'loopback' ? osUser : undefined)
      return void mcp.handleHttp(request, response, { holder, owner, local: false, listener }).catch(err => send(response, 500, { error: (err as Error).message }))
    }
    if (request.method === 'GET' && pathname === '/api/frontends') {
      response.setHeader('Cache-Control', 'no-store')
      const listing = frontends.list()
      if (modernActive()) {
        const list = listing.frontends.map(item => ({ name: item.id || 'simple-ui', title: item.name }))
        const current = frontends.current() ?? list[0]?.name ?? 'modern'
        return send(response, 200, { default: list.some(item => item.name === current) ? current : list[0]?.name ?? current, current, frontends: list })
      }
      return send(response, 200, listing)
    }
    if (request.method === 'POST' && pathname === '/api/frontends') {
      response.setHeader('Cache-Control', 'no-store')
      let body: any = {}
      try { body = await readJson(request) } catch { body = {} }
      const query = new URL(request.url ?? '/', 'http://boardd').searchParams
      const name = query.get('name') ?? (typeof body?.name === 'string' ? body.name : null)
      if (name === null || !frontends.choose(name, holder)) return send(response, 400, { error: '没有这个前端' })
      return send(response, 200, { ok: true, current: frontends.current() })
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (options.extraHandler) {
        void Promise.resolve(options.extraHandler(request, response, { holder, local: false })).then(handled => {
          if (!handled) void api(request, response, { holder, local: false })
        }).catch(err => send(response, 500, { error: (err as Error).message }))
        return
      }
      return void api(request, response, { holder, local: false })
    }
    if (request.method === 'GET' && pathname === '/') {
      const asked = url.searchParams.get('frontend')
      // `?frontend=` (empty) or `simple-ui` opens the bundled SimpleUI for this visit; without one the saved choice
      // or `--frontend` decides. A version 2 frontend is loaded by the bundled page itself, which reads the query.
      const selection = asked === null ? frontends.current() : asked === '' ? 'simple-ui' : asked
      const resolved = selection ? frontends.resolve(selection) : null
      if (resolved?.kind === 'redirect' && resolved.location) {
        response.writeHead(302, { Location: resolved.location, 'Cache-Control': 'no-store' })
        response.end()
        return
      }
      const rootDir = resolved?.uiDir ?? frontends.builtinPage()?.uiDir
      if (rootDir && serveStatic(rootDir, '/', response)) return
    }
    const pageDir = frontends.currentPage()?.uiDir
    const dirs = [...new Set([...(pageDir ? [pageDir] : []), ...frontends.builtinDirs()])]
    if (!dirs.length) return send(response, 404, { error: '网页没有构建' })
    for (const dir of dirs) if (serveStatic(dir, pathname, response)) return
    send(response, 404, { error: 'not found' })
  }
  const unix = createServer((request, response) => {
    const given = request.headers[HOLDER_HEADER]
    let holder = human
    try {
      if (typeof given === 'string') holder = normalizeHolder(given, osUser)
    } catch (error) {
      if (error instanceof HolderError) return send(response, 400, { error: error.message, code: 'invalid' })
      throw error
    }
    const url = requestUrl(request)
    if (!url) return send(response, 400, BAD_TARGET)
    if (url.pathname === '/mcp') {
      return void mcp.handleHttp(request, response, { holder, owner: osUser, local: true, listener: 'unix' }).catch(err => send(response, 500, { error: (err as Error).message }))
    }
    void unixApi(request, response, { holder, local: true })
  })

  const http: Server[] = []
  for (const host of hosts) {
    const server = createServer(handleFor(listenerKind(host)))
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, host, resolve) })
    http.push(server)
  }
  if (existsSync(options.socketPath)) unlinkSync(options.socketPath)
  await new Promise<void>(resolve => unix.listen(options.socketPath, resolve))
  chmodSync(options.socketPath, 0o600)
  const closeServer = (server: Server) => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()) })
  return { http, unix, mcp, close: async () => { await mcp.close(); await Promise.all([...http, unix].map(closeServer)) } }
}
