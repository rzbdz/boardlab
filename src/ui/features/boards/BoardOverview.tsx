/** 概览 in the board sheet: the facts, the queue and the lock buttons. */
import type { Board } from '../../../shared/types.ts'
import { Button, KvList, type KvItem } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardAction } from './boardActions.ts'
import type { BoardQueueEntry } from './boardSheetModel.ts'

export interface BoardStatusListProps {
  board: Board
  /** 状态, 用途, 模式 and 异常, from `boardStatusItems`. */
  items: KvItem[]
}

/** Who holds the board since when, for what, its mode and any problem. */
export const BoardStatusList = overridable('BoardStatusList', function BoardStatusList({ items }: BoardStatusListProps) {
  return <KvList items={items} />
})

export interface BoardQueueProps {
  board: Board
  /** The queue in order, from `boardQueueEntries`; the built-in part shows nothing when it is empty. */
  entries: BoardQueueEntry[]
}

/** 排队顺序: who waits for the lock, in order, with what for. */
export const BoardQueue = overridable('BoardQueue', function BoardQueue({ entries }: BoardQueueProps) {
  if (!entries.length) return null
  return (
    <div className="field-group">
      <span className="field-label">排队顺序</span>
      <ol className="board-queue-list">
        {entries.map(({ waiter, position, who, purpose }) => (
          <li key={waiter.id} className={`board-queue-item ${who.isYou ? 'yours' : ''}`.trim()}>
            <span className="board-queue-pos">{position}</span>
            <strong title={who.tooltip}>{who.label}</strong>
            <span>{purpose}</span>
          </li>
        ))}
      </ol>
    </div>
  )
})

export interface BoardLockActionsProps {
  board: Board
  /** 放锁, 拿锁 or 排队, as offered; see `boardLockActions`. */
  actions: BoardAction[]
}

/** The lock buttons under the facts. */
export const BoardLockActions = overridable('BoardLockActions', function BoardLockActions({ actions }: BoardLockActionsProps) {
  return (
    <div className="sheet-actions">
      {actions.map(action => (
        <Button key={action.kind} variant="primary" disabled={action.disabled} title={action.title} onClick={action.run}>
          {action.label}
        </Button>
      ))}
    </div>
  )
})

export interface BoardOverviewProps {
  board: Board
  status: KvItem[]
  queue: BoardQueueEntry[]
  actions: BoardAction[]
}

/** The 概览 tab: facts, queue and lock buttons. */
export const BoardOverview = overridable('BoardOverview', function BoardOverview({ board, status, queue, actions }: BoardOverviewProps) {
  return (
    <div className="stack-20">
      <BoardStatusList board={board} items={status} />
      <BoardQueue board={board} entries={queue} />
      <BoardLockActions board={board} actions={actions} />
    </div>
  )
})
