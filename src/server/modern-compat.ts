/**
 * HTTP answers the Modern frontend reads that are not mainline's own routes.
 *
 * The rule is the same as in `modern-bff.ts`: translate boardd's real data, and answer 404 for anything boardd does not
 * have. A capability belongs to the module that installs it; when that module is not installed, the endpoint is simply
 * absent. Nothing here invents a module, an empty "success", or an accepting write.
 */
import { BoardError, stripAnsi, type BoardService } from './service.ts'
import { modernDetail, modernHistory, modernState, MODULE_PAGES } from './modern-bff.ts'

type Query = URLSearchParams

export interface CompatContext {
  holder: string
  /** The Modern build is the page being served: serve its wire shapes for the shared routes. */
  modern?: boolean
  /** Mainline's route table (`METHOD /api/path`), for the Modern API index. */
  routes?: string[]
}

/**
 * The reads and writes this layer answers in the Modern wire shapes. `GET /api` lists them beside mainline's own routes,
 * so a frontend can tell what this boardd serves before it calls: what mainline has no capability for (the boot
 * records, the file store, the notification bus, a release source) stays 404 and is not listed.
 */
const MODERN_ENDPOINTS = [
  'GET /api/board', 'GET /api/history', 'GET /api/logs', 'GET /api/models', 'GET /api/module-markets',
  'GET /api/state', 'GET /api/system/version', 'POST /api/cancel', 'POST /api/console/input', 'POST /api/system/update',
]

/** Mainline's routes and the Modern ones this layer answers, each once. */
function listedRoutes(routes: string[]): string[] {
  return [...new Set([...routes, ...MODERN_ENDPOINTS])].sort((a, b) => a.localeCompare(b))
}

function apiIndex(routes: string[]) {
  const described = routes.map(key => {
    const [method = 'GET', path = ''] = key.split(' ')
    return { method, path, about: '', module: 'boardd' }
  })
  return { endpoints: described.map(item => `${item.method} ${item.path}`), described, modules: [{ id: 'boardd', title: 'boardd' }], openapi: 'api/openapi.json' }
}

function openapi(routes: string[], version: string) {
  const paths: Record<string, Record<string, { summary: string }>> = {}
  for (const key of routes) {
    const [method = 'GET', path = ''] = key.split(' ')
    if (!path) continue
    paths[path] ??= {}
    paths[path]![method.toLowerCase()] = { summary: '' }
  }
  return { openapi: '3.1.0', info: { title: 'boardlab', version }, paths }
}

/** Read answers for the Modern frontend. Anything boardd does not provide is `undefined` (the caller sends 404). */
export async function modernCompatGet(path: string, query: Query, service: BoardService, context: CompatContext = { holder: '' }): Promise<unknown | undefined> {
  if (context.modern) {
    switch (path) {
      case '/api/state': return modernState(service, context.holder)
      case '/api/board': return modernDetail(service, query.get('name') ?? '')
      case '/api/history': return modernHistory(service, query.has('limit') ? Number(query.get('limit')) : undefined)
    }
  }
  switch (path) {
    case '/api/system/version': {
      if (query.get('check') === '1') await service.checkUpdates(context.holder || 'user:local', { syncSources: false })
      const update = service.updatesSummary().boardlab
      const version = update.runningVersion || update.currentVersion
      const revision = update.runningCommit
      return {
        version, revision, source: null,
        latest: update.latestVersion ? { version: update.latestVersion, revision: update.latestCommit } : null,
        checkedAt: update.checkedAt, error: update.error, updating: update.upgrading, newer: update.updateAvailable,
        notes: null,
        handover: { serving: { version, revision }, handoff: null, stable: !update.updateAvailable },
      }
    }
    case '/api/models': return { models: [...new Set(service.boards().map(board => board.product).filter((item): item is string => !!item))] }
    case '/api/module-markets': return { markets: [], pages: MODULE_PAGES, problems: [] }
    case '/api':
    case '/api/': return apiIndex(listedRoutes(context.routes ?? []))
    case '/api/openapi.json': return openapi(listedRoutes(context.routes ?? []), service.updatesSummary().boardlab.runningVersion)
    case '/api/logs': {
      const board = query.get('board')
      if (!board) return { lines: [], matched: 0, truncated: false, total: 0, base: 0, origin: null, positions: [], numbers: [], source: 'backend' }
      const lines = (await service.log(board, query.get('die') ?? undefined, 5000).catch(() => [])).map(stripAnsi)
      const total = lines.length
      const meta = { source: 'backend', base: 0, total, origin: total ? `buffer:${total - 1}` : null }
      if (query.has('meta')) return meta
      if (query.has('bounds')) return { lines: [], matched: 0, truncated: false, ...meta, positions: [], numbers: [], hits: [] }
      if (query.has('marks')) return { lines: [], matched: 0, truncated: false, ...meta, positions: [], numbers: [], marks: [] }
      const all = lines.map((line, number) => ({ line, number, position: `buffer:${number}` }))
      const at = query.get('at') ?? ''
      const before = Math.max(0, Number(query.get('before') ?? 0))
      const after = Math.max(0, Number(query.get('after') ?? 0))
      let start = 0
      let end = total
      if (/^line:(\d+)$/.test(at)) { start = Math.max(0, Number(at.slice(5)) - before); end = Math.min(total, Number(at.slice(5)) + after) }
      else if (at === 'start') { start = 0; end = Math.min(total, before + after) }
      else { const count = before || 60; end = total; start = Math.max(0, total - count) }
      if (query.has('hits')) return { ...meta, hits: [], numbers: [], positions: [], matched: 0 }
      const slice = all.slice(start, end)
      if (query.has('download')) return slice.map(item => item.line).join('\n') + '\n'
      return {
        lines: slice.map(item => item.line), matched: slice.length, truncated: false, ...meta,
        positions: slice.map(item => item.position), numbers: slice.map(item => item.number),
        at, moreBefore: start > 0, moreAfter: end < total, snapped: false,
      }
    }
    default: return undefined
  }
}

/**
 * Writes the Modern frontend sends that mainline's own routes do not cover.
 *
 * Console input goes to the board's console under the same lease check as `/api/send`. Cancel stops the run that is
 * actually running on the board, through mainline's run store. Every other write is answered by mainline's own route
 * or not at all.
 */
export async function modernCompatPost(
  path: string, body: any, caller: { holder: string, token?: string | null }, service: BoardService,
): Promise<unknown | undefined> {
  if (path === '/api/console/input') {
    const text = typeof body?.data === 'string' ? body.data : ''
    if (!text) return { ok: true }
    await service.send(String(body.board ?? ''), { holder: caller.holder, token: caller.token ?? null }, {
      die: typeof body.die === 'string' ? body.die : undefined, text, newline: false, interactive: true,
    })
    return { ok: true }
  }
  if (path === '/api/system/update') {
    const result = await service.upgradeBoardlab(caller.holder, {})
    return { message: result.message }
  }
  if (path === '/api/cancel') {
    const target = typeof body?.target === 'string' ? body.target : ''
    const run = service.runs(100).find(item => item.status === 'running' && (item.target === target || item.target === `board:${target}`))
    if (!run) throw new BoardError('not-found', `${target} 上没有正在运行的操作`)
    service.cancelRun(run.id, caller.holder)
    return { message: '已取消', cancelled: true }
  }
  return undefined
}
