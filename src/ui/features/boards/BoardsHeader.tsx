/** The head of the boards page and its tab switch. */
import { Button, Segmented } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardsTabOption, BoardsView } from './boardsView.ts'

export interface BoardsHeaderProps {
  /** The line under the title; none while nothing is registered. */
  summary?: string
  /** Scan proposals waiting to be confirmed; the header links to them when there are any. */
  proposals: number
  onOpenProposals: () => void
}

/** 板子, how many are free and yours, and a link to waiting scan proposals. */
export const BoardsHeader = overridable('BoardsHeader', function BoardsHeader({ summary, proposals, onOpenProposals }: BoardsHeaderProps) {
  return (
    <div className="page-header">
      <div className="page-title-group">
        <h1 className="page-title">板子</h1>
        {summary !== undefined && <span className="page-sub">{summary}</span>}
      </div>
      {proposals > 0 && (
        <Button variant="plain" onClick={onOpenProposals}>
          {proposals} 条扫描建议待确认
        </Button>
      )}
    </div>
  )
})

export interface BoardsTabsProps {
  /** The tabs offered, with their counts. */
  tabs: BoardsTabOption[]
  value: BoardsView
  onChange: (view: BoardsView) => void
}

/** The switch between 本地槽位, 远端插槽 and 空槽位. */
export const BoardsTabs = overridable('BoardsTabs', function BoardsTabs({ tabs, value, onChange }: BoardsTabsProps) {
  return (
    <div className="boards-toolbar">
      <Segmented label="槽位视图" options={tabs} value={value} onChange={onChange} />
    </div>
  )
})
