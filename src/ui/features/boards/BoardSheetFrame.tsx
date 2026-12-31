/** The frame of the board sheet, the console on its console tabs, and 连接. */
import type { ReactNode } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Console, KvList, Sheet, type KvItem, type MenuItem, type SegmentedOption } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardConsoleTab, BoardSheetTab } from './boardConsole.ts'
import { ModuleConsoleFrame } from './ModuleConsoleFrame.tsx'

export interface BoardSheetFrameProps {
  board: Board
  subtitle: string
  /** The header's `⋯` menu. */
  menu: MenuItem[]
  tabs: Array<SegmentedOption<BoardSheetTab>>
  /** The tab on screen. */
  tab: BoardSheetTab
  onTabChange: (tab: BoardSheetTab) => void
  /** Whether a console or the log fills the sheet. */
  consoleMode: boolean
  onClose: () => void
  /** The content of the tab on screen. */
  children: ReactNode
}

/** The inset sheet with the board's name, its menu, the tabs and the close button. */
export const BoardSheetFrame = overridable('BoardSheetFrame', function BoardSheetFrame(props: BoardSheetFrameProps) {
  return (
    <Sheet
      title={props.board.name}
      subtitle={props.subtitle}
      menuItems={props.menu}
      tabs={props.tabs}
      activeTab={props.tab}
      onTabChange={props.onTabChange}
      consoleMode={props.consoleMode}
      onClose={props.onClose}
    >
      {props.children}
    </Sheet>
  )
})

export interface BoardConsolePaneProps {
  board: Board
  /** The console to show: a console module's view, or the built-in console without one. */
  console: BoardConsoleTab
  /** Whether you may type into it. */
  canSend: boolean
}

/** A console of the board: the view of a console module in a frame, or the built-in console. */
export const BoardConsolePane = overridable('BoardConsolePane', function BoardConsolePane({ board, console, canSend }: BoardConsolePaneProps) {
  const { toast, refresh } = useShell()
  if (console.view) {
    return (
      <ModuleConsoleFrame
        key={console.view.moduleId}
        moduleId={console.view.moduleId}
        entry={console.view.entry}
        label={console.label}
        board={board}
        canSend={canSend}
        onToast={toast}
        onRefresh={refresh}
      />
    )
  }
  return (
    <Console
      key={board.name}
      boardName={board.name}
      dies={board.chips}
      canSend={canSend}
      onSend={(die, text) => api.send(board.name, die, text)}
      onError={message => toast(message, true)}
    />
  )
})

export interface BoardConnectionsProps {
  board: Board
  /** 控制方式 and the ports of each die, from `boardConnectionItems`. */
  items: KvItem[]
}

/** The 连接 tab: how the board is controlled and where its ports are. */
export const BoardConnections = overridable('BoardConnections', function BoardConnections({ items }: BoardConnectionsProps) {
  return <KvList items={items} />
})
