import type { Board, ModuleInfo } from '../../../shared/types.ts'

export type BoardSheetTab = 'overview' | 'conn' | 'logs' | 'console' | `console:${string}`
/** One console tab of the board sheet: the built-in console, or the view of a console module. */
export type BoardConsoleTab = { key: 'console' | `console:${string}`, label: string, view?: { moduleId: string, entry: string } }

export type BoardDetailStage = 'overview' | 'console' | 'logs' | 'connection'

export function boardDetailStage(tab: BoardSheetTab): BoardDetailStage {
  if (tab === 'logs') return 'logs'
  if (tab === 'conn') return 'connection'
  if (tab === 'console' || tab.startsWith('console:')) return 'console'
  return 'overview'
}

const isBackend = (module: ModuleInfo) => Boolean(module.manifest.capabilities?.includes('console-backend'))

export function boardConsoleTabs(modules: ModuleInfo[], canConsole: boolean): BoardConsoleTab[] {
  if (!canConsole) return []
  const views = modules.flatMap(module => {
    const view = module.manifest.ui?.consoleView
    return module.enabled && view?.entry ? [{ module, view }] : []
  }).sort((a, b) =>
    Number(!isBackend(a.module)) - Number(!isBackend(b.module))
    || a.module.manifest.name.localeCompare(b.module.manifest.name),
  )
  if (!views.length) return [{ key: 'console', label: '控制台' }]
  return views.map(({ module: { manifest }, view }) => ({
    key: `console:${manifest.id}`,
    label: view.label || (views.length > 1 ? manifest.name : '控制台'),
    view: { moduleId: manifest.id, entry: view.entry },
  }))
}

export function resolveBoardConsole(tabs: BoardConsoleTab[], tab: BoardSheetTab): BoardConsoleTab | undefined {
  if (tab === 'console') return tabs[0]
  if (tab.startsWith('console:')) return tabs.find(item => item.key === tab) ?? tabs[0]
}

/** The console button and menu item of one board, with the reason it is disabled. */
export interface BoardConsoleAction {
  label: string
  disabledReason: string | null
}

/**
 * Whether a board offers console actions. A console that can be opened now always does. One that cannot is still
 * offered when an enabled console module is installed, so the disabled button can say why; without such a module
 * there is nothing to explain and the card keeps its lock action.
 */
export function boardConsoleAction(board: Board, canConsole: boolean, modules: ModuleInfo[]): BoardConsoleAction | null {
  const hasModule = modules.some(module => module.enabled && (Boolean(module.manifest.ui?.consoleView?.entry) || isBackend(module)))
  if (!canConsole && !hasModule) return null
  const label = boardConsoleTabs(modules, true)[0]?.label ?? '控制台'
  if (canConsole) return { label, disabledReason: null }
  return {
    label,
    disabledReason: board.remote && !board.remote.permissions.consoleRead ? '该 Token 未授予串口权限' : '没有在线的串口',
  }
}

/** The sheet tab a click on a board's card opens: the console of a board you hold when it can be opened, else 概览. */
export function boardActivationTab(mine: boolean, action: BoardConsoleAction | null): BoardSheetTab {
  return mine && action && action.disabledReason === null ? 'console' : 'overview'
}

/** The tab the sheet shows: a console only while it can be opened, 日志 only while offered, else 概览. */
export function resolveBoardSheetTab(tab: BoardSheetTab, consoleTabs: BoardConsoleTab[], logsOffered: boolean): BoardSheetTab {
  const active = resolveBoardConsole(consoleTabs, tab)
  if (active) return active.key
  if (tab === 'conn' || (tab === 'logs' && logsOffered)) return tab
  return 'overview'
}
