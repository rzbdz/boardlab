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
      if (!board) return emptyLogs(query)
      return modernLogsFrom(await modernLogLines(service, board, query.get('die')), query)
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

/** A line stamped by the console backend starts with `[YYYY-MM-DD HH:MM:SS]`; other lines carry no time. */
const LOG_STAMP = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]/

/** The lines boardd has for a board's log: the console's latest lines, the only log mainline keeps for a board. */
export async function modernLogLines(service: BoardService, board: string, die?: string | null): Promise<string[]> {
  return (await service.log(board, die ?? undefined, 5000).catch(() => [])).map(stripAnsi)
}

/** What a board's log is, in the Modern wire shape (`LogMeta`): the lines boardd has number from 0. */
export function modernLogMeta(lines: string[]): { source: 'backend', base: number, total: number, origin: string | null, stamp: string | null } {
  return { source: 'backend', base: 0, total: lines.length, origin: lines.length ? 'buffer:0' : null, stamp: null }
}

/** The line numbers a time range covers when lines carry stamps; the whole log when they do not, or when no range is asked. */
function logRange(lines: string[], since: string | undefined, until: string | undefined): { base: number, total: number } {
  if (!since && !until) return { base: 0, total: lines.length }
  const stamps = lines.map(line => LOG_STAMP.exec(line)?.[1] ?? null)
  if (!stamps.some(stamp => stamp !== null)) return { base: 0, total: lines.length }
  let base = 0
  let end = lines.length
  if (since) {
    const at = stamps.findIndex(stamp => stamp !== null && stamp >= since)
    base = at < 0 ? lines.length : at
  }
  if (until) {
    let last = -1
    for (let index = lines.length - 1; index >= 0; index--) {
      const stamp = stamps[index]
      if (stamp !== null && stamp !== undefined && stamp <= until) { last = index; break }
    }
    end = last + 1
  }
  if (end < base) end = base
  return { base, total: end - base }
}

function emptyLogs(query: Query | null = null): Record<string, unknown> {
  const meta = modernLogMeta([])
  if (query?.has('bounds') || query?.has('hits') || query?.has('marks') || query?.has('meta')) return meta
  return { lines: [], matched: 0, truncated: false, ...meta, positions: [], numbers: [] }
}

/**
 * `GET /api/logs` over the lines mainline has: `meta=1` the log's size, `bounds=1` the lines a time range covers,
 * `hits=1` the lines matching a search, `marks=1` no boot marks (mainline keeps none), otherwise a window around `at`
 * (`line:<n>` or `buffer:<n>`, `start`, `end`). `before` lines lie before the centre, the centre itself is read, and
 * `after` lines follow it (the reader better-boardlab's log page talks to counts the centre in `after`). Line numbers
 * are the log's own; the window says whether more lines lie on either side.
 */
export function modernLogsFrom(lines: string[], query: Query): unknown {
  const meta = modernLogMeta(lines)
  const total = lines.length
  if (query.has('meta')) return meta
  if (query.has('bounds')) {
    const range = logRange(lines, query.get('since') ?? undefined, query.get('until') ?? undefined)
    return { ...meta, base: range.base, total: range.total, lines: [], matched: 0, truncated: false, positions: [], numbers: [], hits: [] }
  }
  if (query.has('marks')) return { ...meta, lines: [], matched: 0, truncated: false, positions: [], numbers: [], marks: [] }
  if (query.has('hits')) {
    const range = logRange(lines, query.get('since') ?? undefined, query.get('until') ?? undefined)
    const grep = query.get('grep') ?? ''
    let matches: (line: string) => boolean
    if (query.get('regex') === '1') {
      let pattern: RegExp
      try { pattern = new RegExp(grep) } catch (error) { throw new BoardError('invalid', `不是合法的正则：${(error as Error).message}`) }
      matches = line => pattern.test(line)
    } else {
      const needle = grep.toLowerCase()
      matches = line => line.toLowerCase().includes(needle)
    }
    const rawMax = query.get('maxHits')
    const maxHits = rawMax !== null && rawMax !== '' && Number.isFinite(Number(rawMax)) ? Math.max(0, Math.floor(Number(rawMax))) : 100_000
    const hits: number[] = []
    let matched = 0
    let hitsTruncated = false
    for (let number = range.base; number < range.base + range.total; number++) {
      if (!matches(lines[number] ?? '')) continue
      matched++
      if (hits.length < maxHits) hits.push(number)
      else hitsTruncated = true
    }
    return { ...meta, base: range.base, total: range.total, hits, matched, hitsTruncated, lines: [], truncated: false, positions: [], numbers: [] }
  }

  const before = Math.max(0, Math.floor(Number(query.get('before') ?? 0)) || 0)
  const after = Math.max(0, Math.floor(Number(query.get('after') ?? 0)) || 0)
  const at = query.get('at') ?? ''
  let from: number
  let to: number
  let center: number | null = null
  let snapped = false
  let atPosition: string | null = null
  const named = lineOf(at)
  if (at === 'start') {
    from = 0
    to = Math.min(total, after)
  } else if (at === 'end' || at === '') {
    from = Math.max(0, total - (before || 60))
    to = total
  } else if (named !== null) {
    snapped = total === 0 || named < 0 || named >= total
    center = total > 0 ? Math.max(0, Math.min(total - 1, named)) : null
    if (center === null) { from = 0; to = 0 } else {
      from = Math.max(0, center - before)
      to = Math.min(total, center + after + 1)
      atPosition = `line:${center}`
    }
  } else {
    from = Math.max(0, total - (before || 60))
    to = total
  }
  const kept = lines.slice(from, to)
  if (query.has('download')) return kept.join('\n') + (kept.length ? '\n' : '')
  return {
    lines: kept,
    matched: kept.length,
    truncated: false,
    ...meta,
    positions: kept.map((_, index) => `line:${from + index}`),
    numbers: kept.map((_, index) => from + index),
    at: atPosition,
    moreBefore: from > 0,
    moreAfter: to < total,
    snapped,
  }
}

function lineOf(at: string): number | null {
  const match = /^(?:line|buffer):(\d+)$/.exec(at)
  return match ? Number(match[1]) : null
}
