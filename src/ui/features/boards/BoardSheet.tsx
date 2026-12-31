/** Right inset Sheet for a board: 概览 / 控制台 / 日志 / 连接. */
import type { Board } from '../../../shared/types.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardSheetTab } from './boardConsole.ts'
import { BoardLogs } from './BoardLogs.tsx'
import { BoardOverview } from './BoardOverview.tsx'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import { BoardConnections, BoardConsolePane, BoardSheetFrame } from './BoardSheetFrame.tsx'
import { useBoardSheet } from './useBoardSheet.ts'

export interface BoardSheetProps {
  /** The board as it is now. */
  board: Board
  /** The tab asked for. */
  tab: BoardSheetTab
  onTabChange: (tab: BoardSheetTab) => void
  onClose: () => void
  /** Opens the 拿锁, 排队 or 抢锁 prompt. */
  onPrompt: (prompt: BoardPrompt) => void
}

export const BoardSheet = overridable('BoardSheet', function BoardSheet({ board, tab, onTabChange, onClose, onPrompt }: BoardSheetProps) {
  const sheet = useBoardSheet({ board, tab, onTabChange, onPrompt })
  return (
    <BoardSheetFrame
      board={board}
      subtitle={sheet.subtitle}
      menu={sheet.menu}
      tabs={sheet.tabs}
      tab={sheet.tab}
      onTabChange={onTabChange}
      consoleMode={sheet.consoleMode}
      onClose={onClose}
    >
      {sheet.tab === 'overview' && <BoardOverview board={board} status={sheet.status} queue={sheet.queue} actions={sheet.actions} />}
      {sheet.console && <BoardConsolePane board={board} console={sheet.console} canSend={sheet.canSend} />}
      {sheet.tab === 'conn' && <BoardConnections board={board} items={sheet.connections} />}
      {sheet.tab === 'logs' && <BoardLogs key={board.name} board={board} />}
    </BoardSheetFrame>
  )
})
