/** The state and operations of a board's sheet, for the built-in sheet and for one a frontend lays out anew. */
import { useEffect } from 'react'
import type { Board } from '../../../shared/types.ts'
import { useShell } from '../../app/context.ts'
import type { KvItem, MenuItem, SegmentedOption } from '../../components/index.ts'
import { boardLockActions, type BoardAction } from './boardActions.ts'
import { boardConsoleTabs, resolveBoardConsole, resolveBoardSheetTab, type BoardConsoleTab, type BoardSheetTab } from './boardConsole.ts'
import { offersBoardLogs } from './boardLog.ts'
import { buildBoardMenu } from './boardMenu.ts'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import { boardConnectionItems, boardQueueEntries, boardSheetSubtitle, boardStatusItems, type BoardQueueEntry } from './boardSheetModel.ts'
import { getBoardRowMeta, type BoardRowMeta } from './boardState.ts'

export interface BoardSheetOptions {
  board: Board
  /** The tab asked for; the sheet shows `tab` of the model, which falls back when this one is not offered. */
  tab: BoardSheetTab
  onTabChange: (tab: BoardSheetTab) => void
  onPrompt: (prompt: BoardPrompt) => void
}

export interface BoardSheetModel {
  meta: BoardRowMeta
  /** Product and where the board sits. */
  subtitle: string
  /** The header's `⋯` menu: 复位, fastboot, 退出排队, 抢锁; the lock buttons of 概览 are left out. */
  menu: MenuItem[]
  /** 概览, one tab per console, 日志 when a port can be read, 连接. */
  tabs: Array<SegmentedOption<BoardSheetTab>>
  /** The tab on screen. */
  tab: BoardSheetTab
  /** The console on screen, when a console tab is. */
  console: BoardConsoleTab | null
  /** Whether a console or the log fills the sheet. */
  consoleMode: boolean
  /** Whether you may type into the console: your lock and control of the board. */
  canSend: boolean
  /** 状态, 用途, 模式, 异常. */
  status: KvItem[]
  queue: BoardQueueEntry[]
  /** 放锁, 拿锁 or 排队, as offered. */
  actions: BoardAction[]
  /** 控制方式 and the ports of each die. */
  connections: KvItem[]
}

/** The board sheet's view model; call it inside the shell. */
export function useBoardSheet({ board, tab, onTabChange, onPrompt }: BoardSheetOptions): BoardSheetModel {
  const { state, modules, you, busy, run, confirm } = useShell()
  const meta = getBoardRowMeta(board, state.slots, you)
  const consoleTabs = boardConsoleTabs(modules, meta.canConsole)
  const resolvedConsole = resolveBoardConsole(consoleTabs, tab)
  const logsOffered = offersBoardLogs(board)
  const effectiveTab = resolveBoardSheetTab(tab, consoleTabs, logsOffered)

  // A 日志 tab that cannot be read any more stays on 概览 instead of coming back by itself.
  useEffect(() => {
    if (tab === 'logs' && !logsOffered) onTabChange('overview')
  }, [tab, logsOffered, onTabChange])

  return {
    meta,
    subtitle: boardSheetSubtitle(board),
    menu: buildBoardMenu({ board, slots: state.slots, you, busy, run, confirm, onPrompt, excludePrimary: true }),
    tabs: [
      { key: 'overview', label: '概览' },
      ...consoleTabs.map(item => ({ key: item.key, label: item.label })),
      ...(logsOffered ? [{ key: 'logs' as const, label: '日志' }] : []),
      { key: 'conn', label: '连接' },
    ],
    tab: effectiveTab,
    console: resolvedConsole ?? null,
    consoleMode: Boolean(resolvedConsole) || effectiveTab === 'logs',
    canSend: meta.mine && meta.canControl,
    status: boardStatusItems(board, meta, you),
    queue: boardQueueEntries(board, you),
    actions: boardLockActions({ board, meta, you, busy, consoleAction: null, run, onPrompt, onOpen: onTabChange }),
    connections: boardConnectionItems(board, meta.slot, modules),
  }
}
