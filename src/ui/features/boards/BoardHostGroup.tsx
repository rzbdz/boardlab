/** The boards of one host on the boards page, under a heading. */
import type { ReactNode } from 'react'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardGroup } from './boardState.ts'

export interface BoardGroupHeadingProps {
  /** The host: this bench or one peer, with a hint when two peers share a label. */
  group: BoardGroup
  /** The id the group's section is labelled by. */
  id: string
}

/** The host's name, the hint that tells two of the same name apart, and how many boards it has. */
export const BoardGroupHeading = overridable('BoardGroupHeading', function BoardGroupHeading({ group, id }: BoardGroupHeadingProps) {
  return (
    <h2 className="board-group-heading" id={id}>
      <span className="board-group-label">{group.label}</span>
      {group.hint && <span className="board-group-hint">{group.hint}</span>}
      <span className="board-group-count">{group.boards.length}</span>
    </h2>
  )
})

export interface BoardHostGroupProps {
  group: BoardGroup
  /** A unique id for the heading. */
  headingId: string
  /** The cards of `group.boards`, in order. */
  children: ReactNode
}

/** One host's section: its heading and the grid of its board cards. */
export const BoardHostGroup = overridable('BoardHostGroup', function BoardHostGroup({ group, headingId, children }: BoardHostGroupProps) {
  return (
    <section className="board-group" aria-labelledby={headingId}>
      <BoardGroupHeading group={group} id={headingId} />
      <div className="board-card-grid">
        {children}
      </div>
    </section>
  )
})
