/** Read-only compatibility answers used by frontends which expose optional BoardLab capabilities. */
import type { BoardService } from './service.ts'

type Query = URLSearchParams

/**
 * Serve the generic read side of the Modern frontend contract.  Optional providers own their detailed state and
 * remain absent when they are not installed.  Returning the documented empty shape keeps a frontend usable while
 * avoiding provider- or site-specific data in boardd.
 */
export async function modernCompatGet(path: string, query: Query, service: BoardService): Promise<unknown | undefined> {
  switch (path) {
    case '/api/system/version': {
      const update = service.updatesSummary().boardlab
      return { version: update.runningVersion || update.currentVersion, revision: update.runningCommit, notes: null, checkedAt: update.checkedAt }
    }
    case '/api/system/source': return { source: null }
    case '/api/version': return { version: service.updatesSummary().boardlab.runningVersion }
    case '/api/models': return { models: [...new Set(service.boards().map(board => board.product).filter((item): item is string => !!item))] }
    case '/api/alerts': return { alerts: [], channels: [] }
    case '/api/human/requests': return { items: [], open: 0 }
    case '/api/console-watch': return { watchers: [] }
    case '/api/chat/sessions': return { agents: [], sessions: [] }
    case '/api/ca': return { cert: null, error: null, notAfter: null, subject: null }
    case '/api/files/usage': return { files: [], free: null, keepDays: null, max: null, pending: 0, used: 0 }
    case '/api/module-markets': return { markets: [], pages: [], problems: [] }
    case '/api/market': return { canReload: false, markets: [], problems: [], selected: null }
    case '/api/markets': return []
    case '/api/jtag/debuggers': return { debuggers: [], snapshots: [] }
    case '/api/jtag/profiles': return { profiles: [] }
    case '/api/nexus-images/autocache/cache': return { entries: [], usage: null }
    case '/api/boardctrl/site': return { ready: false, hosts: [], images: [], problems: [], skills: [], socs: [] }
    case '/api/boardctrl/boards': return { boards: [] }
    case '/api/labs/kinds': return service.labSettings().map(lab => ({ id: lab.id, kind: lab.kind, module: lab.kind }))
    case '/api/labs/slots': return { at: new Date().toISOString(), error: null, hosts: [], refreshing: false }
    case '/api/openapi.json': return { openapi: '3.1.0', info: { title: 'BoardLab API', version: service.updatesSummary().boardlab.runningVersion }, paths: {} }
    case '/api':
    case '/api/': return { openapi: {}, endpoints: [], modules: [], described: 0 }
    case '/api/boot/methods': return { methods: [{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true, writes: true }] }
    case '/api/boot/options': return { breaks: [], variants: [] }
    case '/api/flash/tools': return { tools: [] }
    case '/api/relay': return { supported: false, channels: [] }
    case '/api/serial/config': {
      const board = query.get('board')
      return { serial: { board, die: query.get('die'), baud: 115200, supported: !!board, presets: [115200, 921600, 1500000], min: 50, max: 10000000 } }
    }
    case '/api/logs': {
      const board = query.get('board')
      if (!board) return { lines: [], matched: 0, truncated: false, total: 0, base: 0, origin: null, positions: [], numbers: [], source: 'backend' }
      const lines = await service.log(board, query.get('die') ?? undefined, Number(query.get('limit') ?? 200)).catch(() => [])
      const numbered = lines.map((line, number) => ({ line, number, position: null }))
      if (query.has('meta')) return { source: 'backend', base: 0, total: lines.length, origin: null }
      if (query.has('bounds')) return { lines: [], matched: 0, truncated: false, total: lines.length, base: 0, origin: null, hits: [] }
      if (query.has('marks')) return { lines: [], matched: 0, truncated: false, total: lines.length, base: 0, origin: null, marks: [] }
      return { lines, matched: lines.length, truncated: false, total: lines.length, base: 0, origin: null, positions: numbered.map(item => item.position), numbers: numbered.map(item => item.number), source: 'backend' }
    }
    case '/api/boots': return { board: query.get('board'), boots: [] }
    default: {
      if (/^\/api\/markets\/[^/]+\/(list|search|targets)$/.test(path)) {
        const market = decodeURIComponent(path.split('/')[3] ?? '')
        if (path.endsWith('/targets')) return { targets: [] }
        return { entries: [], market, path: query.get('path') ?? '', readAt: new Date().toISOString() }
      }
      if (/^\/api\/labs\/discover\/methods$/.test(path)) return []
      return undefined
    }
  }
}
