/** What the boards page shows when there is nothing to list: no slots, no boards on a tab, and the empty slots. */
import type { Slot } from '../../../shared/types.ts'
import { Button, EmptyState, Panel, Row, SlotGlyph } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface BoardsNoSlotsProps {
  onOpenModules: () => void
}

/** No slot and no board yet: points to 模块, where slot modules are set up. */
export const BoardsNoSlots = overridable('BoardsNoSlots', function BoardsNoSlots({ onOpenModules }: BoardsNoSlotsProps) {
  return (
    <Panel>
      <EmptyState
        title="还没有槽位和板子"
        description="请先到「模块」启用并配置带板子插槽功能的模块。"
        action={<Button variant="primary" onClick={onOpenModules}>去模块</Button>}
      />
    </Panel>
  )
})

export interface BoardsNoBoardsProps {
  /** The tab without boards: 本地槽位 points to 扫描, 远端插槽 to 模块. */
  view: 'local' | 'remote'
  onOpenScan: () => void
  onOpenModules: () => void
}

/** A tab without boards, with the place to go to add some. */
export const BoardsNoBoards = overridable('BoardsNoBoards', function BoardsNoBoards({ view, onOpenScan, onOpenModules }: BoardsNoBoardsProps) {
  return (
    <Panel>
      <EmptyState
        description={view === 'local' ? '还没有发现本地板子。' : '还没有远端板子。'}
        action={
          <Button variant="primary" onClick={view === 'local' ? onOpenScan : onOpenModules}>
            {view === 'local' ? '去扫描' : '去模块'}
          </Button>
        }
      />
    </Panel>
  )
})

export interface BoardEmptySlotRowProps {
  slot: Slot
  /** The second line, from `emptySlotHint`. */
  hint: string
  onOpenScan: () => void
}

/** A slot without a board on 空槽位, with 去扫描. */
export const BoardEmptySlotRow = overridable('BoardEmptySlotRow', function BoardEmptySlotRow({ slot, hint, onOpenScan }: BoardEmptySlotRowProps) {
  return (
    <Row className="board-row is-empty">
      <SlotGlyph label={slot.slot} tone="empty" />
      <div className="board-main">
        <div className="board-name">槽位 {slot.slot} 空着</div>
        <div className="board-meta">{hint}</div>
      </div>
      <div className="board-actions">
        <Button variant="plain" onClick={onOpenScan}>去扫描</Button>
      </div>
    </Row>
  )
})
