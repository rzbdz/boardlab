/** A board's card on the boards page: slot, name, state, its button and the `⋯` menu. */
import type { Board } from '../../../shared/types.ts'
import { Button, IconMore, Menu, Row, SlotGlyph, StatusDot, type MenuItem } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardAction } from './boardActions.ts'
import type { BoardConsoleAction, BoardSheetTab } from './boardConsole.ts'
import type { BoardRowMeta } from './boardState.ts'

/**
 * Everything a card, a list row or a table row of one board shows and can do; `useBoardsPage().card(board)` returns it.
 */
export interface BoardCardProps {
  board: Board
  /** Tone, state words, second line and what you may do, from `getBoardRowMeta`. */
  meta: BoardRowMeta
  /** The console button or menu item, with why it is disabled; null when the board offers no console. */
  console: BoardConsoleAction | null
  /** The one button of the card: console, 放锁, 退出排队, 排队 or 拿锁. */
  action: BoardAction
  /** The items of the `⋯` menu. */
  menu: MenuItem[]
  /** Opens the board's sheet on `tab`; without one, on the console of your board when it opens, else on 概览. */
  onOpen: (tab?: BoardSheetTab) => void
}

export interface BoardMoreMenuProps {
  board: Board
  /** The menu's items; see `buildBoardMenu`. */
  items: MenuItem[]
}

/** The `⋯` button of a board and the menu it opens. */
export const BoardMoreMenu = overridable('BoardMoreMenu', function BoardMoreMenu({ board, items }: BoardMoreMenuProps) {
  return (
    <Menu
      items={items}
      trigger={({ toggle, ref }) => (
        <button
          ref={ref}
          type="button"
          className="icon-btn"
          aria-label={`${board.name} 更多操作`}
          onClick={toggle}
        >
          <IconMore size={16} />
        </button>
      )}
    />
  )
})

export interface BoardCardActionsProps {
  board: Board
  /** The one button; 拿锁 is the primary one. */
  action: BoardAction
  /** The items of the `⋯` menu. */
  menu: MenuItem[]
}

/** The card's button and its `⋯` menu; a click here does not open the sheet. */
export const BoardCardActions = overridable('BoardCardActions', function BoardCardActions({ board, action, menu }: BoardCardActionsProps) {
  return (
    <div className="board-actions" onClick={event => event.stopPropagation()}>
      <Button
        variant={action.kind === 'lock' ? 'primary' : undefined}
        disabled={action.disabled}
        title={action.title}
        onClick={action.run}
      >
        {action.label}
      </Button>
      <BoardMoreMenu board={board} items={menu} />
    </div>
  )
})

/** One board in the grid; a click on it opens its sheet. */
export const BoardCard = overridable('BoardCard', function BoardCard({ board, meta, action, menu, onOpen }: BoardCardProps) {
  return (
    <Row className="board-card" data-board={board.name} onActivate={() => onOpen()}>
      <SlotGlyph label={meta.glyphText} tone={meta.tone} />
      <div className="board-main">
        <div className="board-name">{board.name}</div>
        <div className="board-meta" title={meta.secondaryLine}>{meta.secondaryLine}</div>
      </div>
      <StatusDot tone={meta.tone} label={meta.stateLabel} title={meta.stateTooltip} className="board-state" />
      <BoardCardActions board={board} action={action} menu={menu} />
    </Row>
  )
})
