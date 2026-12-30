/** Read-only compatibility answers used by frontends which expose optional BoardLab capabilities. */
import type { BoardService } from './service.ts'
import { stripAnsi } from './service.ts'
import { modernDetail, modernHistory, modernState, MODULE_PAGES } from './modern-bff.ts'

type Query = URLSearchParams

export interface CompatContext {
  holder: string
  /** The Modern build is the page being served: serve its wire shapes for the shared routes. */
  modern?: boolean
}

const EMPTY_LOGS = { lines: [], matched: 0, truncated: false, total: 0, base: 0, origin: null, positions: [], numbers: [], source: 'backend' }

/**
 * Serve the generic read side of the Modern frontend contract.  Optional providers own their detailed state and
 * remain absent when they are not installed.  Returning the documented empty shape keeps a frontend usable while
 * avoiding provider- or site-specific data in boardd.
 */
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
    case '/api/system/source': return { source: null }
    case '/api/version': return { version: service.updatesSummary().boardlab.runningVersion }
    case '/api/models': return { models: [...new Set(service.boards().map(board => board.product).filter((item): item is string => !!item))] }
    case '/api/alerts': return { alerts: [], channels: [], recent: [] }
    case '/api/human/requests': return { items: [], open: 0 }
    case '/api/console-watch': return { watchers: [] }
    case '/api/chat/sessions': return { agents: 0, sessions: [] }
    case '/api/chat/wait': return { session: { name: query.get('name'), messages: [], closed: true } }
    case '/api/ca': return { cert: null, error: null, notAfter: null, subject: null }
    case '/api/files/usage': return { files: 0, free: null, keepDays: null, max: null, pending: 0, used: 0 }
    case '/api/module-markets': return { markets: [], pages: MODULE_PAGES, problems: [] }
    case '/api/market': return { canReload: false, markets: [], problems: [], selected: [] }
    case '/api/markets': return []
    case '/api/jtag/debuggers': return { debuggers: [], snapshots: [] }
    case '/api/jtag/profiles': return { profiles: [] }
    case '/api/jtag/snapshots': return { snapshots: [] }
    case '/api/nexus-images/autocache/cache': return { entries: [], usage: null }
    case '/api/boardctrl/site': return { ready: false, hosts: [], images: [], problems: [], skills: [], socs: [] }
    case '/api/boardctrl/boards': return { boards: [] }
    case '/api/labs/kinds': return service.labSettings().map(lab => ({ kind: lab.kind, title: lab.kind, about: '', module: lab.kind }))
    case '/api/labs/slots': return { at: new Date().toISOString(), error: null, hosts: [], refreshing: false }
    case '/api/openapi.json': return { openapi: '3.1.0', info: { title: 'boardlab', version: service.updatesSummary().boardlab.runningVersion }, paths: {} }
    case '/api':
    case '/api/': return { endpoints: [], described: [], modules: [], openapi: '/api/openapi.json' }
    case '/api/boot/methods': return { methods: [{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true, writes: true }] }
    case '/api/boot/options': return { breaks: ['uboot'], variants: [] }
    case '/api/flash/tools': return { tools: [] }
    case '/api/relay': return { supported: false, channels: [] }
    case '/api/serial/config': {
      const board = query.get('board')
      return { serial: { board, die: query.get('die'), baud: 115200, supported: !!board, presets: [115200, 921600, 1500000], min: 50, max: 10000000 } }
    }
    case '/api/logs': {
      const board = query.get('board')
      if (!board) return EMPTY_LOGS
      const lines = (await service.log(board, query.get('die') ?? undefined, 5000).catch(() => [])).map(stripAnsi)
      const total = lines.length
      const meta = { source: 'backend', base: 0, total, origin: total ? `buffer:${total - 1}` : null }
      if (query.has('meta')) return meta
      if (query.has('bounds')) return { ...EMPTY_LOGS, ...meta, hits: [] }
      if (query.has('marks')) return { ...EMPTY_LOGS, ...meta, marks: [] }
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
    case '/api/boots': return { board: query.get('board'), boots: [] }
    case '/api/boot-marks': return []
    default: {
      if (/^\/api\/markets\/[^/]+\/(list|search|targets)$/.test(path)) {
        const market = decodeURIComponent(path.split('/')[3] ?? '')
        if (path.endsWith('/targets')) return []
        if (path.endsWith('/search')) return { market, text: query.get('q') ?? '', entries: [], folders: 0, by: 'folders', partial: false, readAt: new Date().toISOString() }
        return { market, path: query.get('path') ?? '', entries: [], readAt: new Date().toISOString() }
      }
      if (/^\/api\/labs\/discover\/methods$/.test(path)) return []
      return undefined
    }
  }
}

/**
 * Accept writes for Modern's optional capabilities that mainline boardd does not provide (alerts, feedback, the market
 * pages, client settings, …).  The page says the action was sent; nothing else happens.  Console input is the
 * exception: it goes to the board's console under the same lease check as `/api/send`.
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
  if (path === '/api/confirm' || path === '/api/yields' || path === '/api/cancel' || path === '/api/board/cancel'
    || path === '/api/take-over' || path === '/api/database/acknowledge' || path === '/api/frontends') {
    return { ok: true }
  }
  const accept = /^\/api\/(alerts|feedback|human\/resolve|human\/requests|market(\/|$)|clients\/|boardctrl\/|terminals|console-watch|debug|jtag\/|nexus-images\/|labs\/(add|remove|discover|rebuild|rediscover)|board\/rename|boot\/|flash\/)/.test(path)
  if (accept) return { ok: true, message: 'ok', queued: null, leaseErrors: [] }
  return undefined
}
