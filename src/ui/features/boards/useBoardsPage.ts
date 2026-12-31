/** The state and operations of the boards page, for the built-in page and for a page a frontend lays out anew. */
import { useMemo, useState } from 'react'
import type { Board, Slot } from '../../../shared/types.ts'
import { useShell } from '../../app/context.ts'
import { boardAction } from './boardActions.ts'
import type { BoardCardProps } from './BoardCard.tsx'
import { boardActivationTab, boardConsoleAction, type BoardSheetTab } from './boardConsole.ts'
import { boardCardAction, buildBoardMenu } from './boardMenu.ts'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import {
  boardsAreEmpty,
  boardsSummary,
  boardsTabOptions,
  emptySlotsOf,
  localBoardsOf,
  remoteBoardsOf,
  resolveBoardsView,
  type BoardsTabOption,
  type BoardsView,
} from './boardsView.ts'
import { getBoardRowMeta, groupBoards, type BoardGroup } from './boardState.ts'

export interface BoardsPageModel {
  /** No slot and no board yet: the page shows only its title and a pointer to 模块. */
  empty: boolean
  /** The line under the title, such as 「3 块空闲，你正在用 1 块」. */
  summary: string
  /** How many scan proposals wait to be confirmed. */
  proposals: number
  /** The tabs offered, in order; a page with one tab shows no switch. */
  tabs: BoardsTabOption[]
  /** The tab on screen. */
  view: BoardsView
  /** Switches the tab and keeps it in the address. */
  setView: (view: BoardsView) => void
  /** Every board of this bench, by slot. */
  localBoards: Board[]
  /** Every board peers share, by peer and slot. */
  remoteBoards: Board[]
  /** Slots without a board, by number. */
  emptySlots: Slot[]
  /** The boards of the tab on screen; none on 空槽位. */
  boards: Board[]
  /** `boards` grouped by host. */
  groups: BoardGroup[]
  /** The model of one board's card; works for any board of the state, not only those in `boards`. */
  card: (board: Board) => BoardCardProps
  /** The open board sheet: the board as it is now and the tab asked for; null when closed or the board is gone. */
  sheet: { board: Board, tab: BoardSheetTab } | null
  openSheet: (board: Board, tab: BoardSheetTab) => void
  setSheetTab: (tab: BoardSheetTab) => void
  closeSheet: () => void
  /** The open 拿锁 / 排队 / 抢锁 prompt. */
  prompt: BoardPrompt | null
  openPrompt: (prompt: BoardPrompt) => void
  closePrompt: () => void
  /** Goes to 扫描, to confirm proposals or register a board. */
  openScan: () => void
  /** Goes to 模块, to set up slots or remote boards. */
  openModules: () => void
}

/** The boards page's view model; call it inside the shell, as a page does. */
export function useBoardsPage(): BoardsPageModel {
  const { state, modules, you, busy, subRoute, run, confirm, navigate } = useShell()
  const [sheet, setSheet] = useState<{ boardName: string, tab: BoardSheetTab } | null>(null)
  const [prompt, setPrompt] = useState<BoardPrompt | null>(null)

  const localBoards = useMemo(() => localBoardsOf(state.boards), [state.boards])
  const remoteBoards = useMemo(() => remoteBoardsOf(state.boards), [state.boards])
  const emptySlots = useMemo(() => emptySlotsOf(state.slots, localBoards), [state.slots, localBoards])
  const tabs = boardsTabOptions(localBoards.length, remoteBoards.length, emptySlots.length)
  const view = resolveBoardsView(subRoute, tabs, localBoards.length, remoteBoards.length)
  const boards = view === 'remote' ? remoteBoards : view === 'local' ? localBoards : []
  const groups = useMemo(() => groupBoards(view === 'remote' ? remoteBoards : localBoards), [view, remoteBoards, localBoards])

  const openSheet = (board: Board, tab: BoardSheetTab) => setSheet({ boardName: board.name, tab })

  const card = (board: Board): BoardCardProps => {
    const meta = getBoardRowMeta(board, state.slots, you)
    const consoleAction = boardConsoleAction(board, meta.canConsole, modules)
    const onOpenTab = (tab: BoardSheetTab) => openSheet(board, tab)
    return {
      board,
      meta,
      console: consoleAction,
      action: boardAction(boardCardAction(board, meta, consoleAction), {
        board, meta, you, busy, consoleAction, run, onPrompt: setPrompt, onOpen: onOpenTab,
      }),
      menu: buildBoardMenu({
        board, slots: state.slots, you, busy, run, confirm, onPrompt: setPrompt, onOpenSheet: onOpenTab, consoleAction,
      }),
      onOpen: tab => onOpenTab(tab ?? boardActivationTab(meta.mine, consoleAction)),
    }
  }

  const sheetBoard = sheet ? state.boards.find(b => b.name === sheet.boardName) ?? null : null

  return {
    empty: boardsAreEmpty(state),
    summary: boardsSummary(state.boards, you),
    proposals: state.proposals.length,
    tabs,
    view,
    setView: next => navigate('boards', next === 'local' ? '' : next),
    localBoards,
    remoteBoards,
    emptySlots,
    boards,
    groups,
    card,
    sheet: sheet && sheetBoard ? { board: sheetBoard, tab: sheet.tab } : null,
    openSheet,
    setSheetTab: tab => setSheet(current => current && { ...current, tab }),
    closeSheet: () => setSheet(null),
    prompt,
    openPrompt: setPrompt,
    closePrompt: () => setPrompt(null),
    openScan: () => navigate('scan'),
    openModules: () => navigate('modules'),
  }
}
