/** What a board's buttons say and do, ready for a card, a row or the sheet to show. */
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import type { ShellContextValue } from '../../app/context.ts'
import type { BoardConsoleAction, BoardSheetTab } from './boardConsole.ts'
import type { BoardCardAction } from './boardMenu.ts'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import { unlockLabels } from './boardsView.ts'
import { holderOn, type BoardRowMeta } from './boardState.ts'

/** One action on a board, as a button shows it. */
export interface BoardAction {
  /** Which action it is, for a part that shows its own words or icon. */
  kind: BoardCardAction
  /** The words on the button, such as 拿锁 or 放锁给 alice. */
  label: string
  disabled: boolean
  /** Why it is disabled, when the page can say. */
  title?: string
  /** Does it: opens the console or a prompt, or sends the request. */
  run: () => void
}

/** What the actions of one board need from the page. */
export interface BoardActionContext {
  board: Board
  meta: BoardRowMeta
  you: string
  busy: boolean
  /** From `boardConsoleAction`; needed for `console` only. */
  consoleAction: BoardConsoleAction | null
  run: ShellContextValue['run']
  onPrompt: (prompt: BoardPrompt) => void
  onOpen: (tab: BoardSheetTab) => void
}

/** The action `kind` on the board of `context`. */
export function boardAction(kind: BoardCardAction, context: BoardActionContext): BoardAction {
  const { board, meta, you, busy, consoleAction, run, onPrompt, onOpen } = context
  const blocked = busy || !meta.canControl
  switch (kind) {
    case 'console':
      return {
        kind,
        label: consoleAction?.label ?? '控制台',
        disabled: consoleAction ? consoleAction.disabledReason !== null : true,
        title: consoleAction?.disabledReason ?? undefined,
        run: () => onOpen('console'),
      }
    case 'unlock': {
      const nextWaiter = board.waiters[0]
      const labels = unlockLabels(nextWaiter ? holderOn(board, nextWaiter.holder, you).label : null)
      return { kind, label: labels.label, disabled: blocked, run: () => void run(labels.toast, () => api.unlock(board.name)) }
    }
    case 'unqueue':
      return { kind, label: '退出排队', disabled: blocked, run: () => void run('已退出排队', () => api.unqueue(board.name)) }
    case 'queue':
      return { kind, label: '排队', disabled: blocked, run: () => onPrompt({ kind: 'queue', board }) }
    case 'lock':
      return { kind, label: '拿锁', disabled: blocked, run: () => onPrompt({ kind: 'lock', board }) }
  }
}

/** The lock actions the sheet offers: 放锁 for your board, 拿锁 for a free one, 排队 for one held by someone else. */
export function boardLockActions(context: BoardActionContext): BoardAction[] {
  const { board, meta } = context
  const kinds: BoardCardAction[] = [
    ...(meta.mine ? ['unlock' as const] : []),
    ...(!board.lease ? ['lock' as const] : []),
    ...(board.lease && !meta.mine && meta.queuePosition < 0 ? ['queue' as const] : []),
  ]
  return kinds.map(kind => boardAction(kind, context))
}
