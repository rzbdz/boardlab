/** Pure derivations of the boards page: which boards each tab shows, the tabs, the summary and the empty slots. */
import type { Board, Slot, State } from '../../../shared/types.ts'
import { inChinese } from '../../components/index.ts'
import type { BoardRowMeta } from './boardState.ts'

/** The tabs of the boards page; `empty` lists the slots without a board. */
export type BoardsView = 'local' | 'remote' | 'empty'

export interface BoardsTabOption {
  key: BoardsView
  label: string
  count: number
}

/** Boards of this bench, by slot. */
export function localBoardsOf(boards: Board[]): Board[] {
  return boards.filter(b => !b.remote).sort((a, b) => (a.slot ?? Infinity) - (b.slot ?? Infinity))
}

/** Boards shared by peers, by peer and then by their slot there. */
export function remoteBoardsOf(boards: Board[]): Board[] {
  return boards
    .filter(b => !!b.remote)
    .sort((a, b) =>
      a.remote!.peerLabel.localeCompare(b.remote!.peerLabel)
      || (a.remote!.peerId ?? '').localeCompare(b.remote!.peerId ?? '')
      || ((a.remote!.remoteSlot ?? Infinity) - (b.remote!.remoteSlot ?? Infinity))
      || a.name.localeCompare(b.name),
    )
}

/** Slots no local board is registered in, by number. */
export function emptySlotsOf(slots: Slot[], localBoards: Board[]): Slot[] {
  return slots.filter(slot => !localBoards.some(b => b.slot === slot.slot)).sort((a, b) => a.slot - b.slot)
}

/** 本地槽位 always; 远端插槽 and 空槽位 only when they have something to show. */
export function boardsTabOptions(local: number, remote: number, empty: number): BoardsTabOption[] {
  return [
    { key: 'local', label: '本地槽位', count: local },
    ...(remote > 0 ? [{ key: 'remote' as const, label: '远端插槽', count: remote }] : []),
    ...(empty > 0 ? [{ key: 'empty' as const, label: '空槽位', count: empty }] : []),
  ]
}

/** The tab on screen: the one in the address while it is offered, else 远端插槽 when only remote boards exist, else 本地槽位. */
export function resolveBoardsView(requested: string, options: BoardsTabOption[], local: number, remote: number): BoardsView {
  const fallback: BoardsView = local === 0 && remote > 0 ? 'remote' : 'local'
  return options.find(item => item.key === (requested || fallback))?.key ?? fallback
}

/** The line under the title: how many boards are free and how many you hold. */
export function boardsSummary(boards: Board[], you: string): string {
  const free = boards.filter(b => !b.lease).length
  const mine = boards.filter(b => b.lease?.holder === you).length
  return `${free} 块空闲${mine ? `，你正在用 ${mine} 块` : ''}`
}

/** Whether there is nothing to show yet: no slot and no board. */
export function boardsAreEmpty(state: Pick<State, 'slots' | 'boards'>): boolean {
  return !state.slots.length && !state.boards.length
}

/** The second line of an empty slot: what controls it and how to register a board in it. */
export function emptySlotHint(slot: Slot): string {
  return slot.label
    ? `${slot.label}${slot.canFastboot ? '' : '，只能复位'}；接上板子后扫描即可登记`
    : slot.canFastboot
      ? '接上板子后扫描即可登记'
      : '只能复位；接上板子后扫描即可登记'
}

/** 放锁, or 放锁给 the next in the queue, with the toast it ends with. */
export function unlockLabels(nextLabel: string | null): { label: string, toast: string } {
  return nextLabel
    ? { label: `放锁给${inChinese(nextLabel)}`.trimEnd(), toast: `已放锁，已交给${inChinese(nextLabel)}`.trimEnd() }
    : { label: '放锁', toast: '已放锁' }
}

/** Board filters a page can offer; `attention` is a board with a problem. */
export type BoardFilter = 'all' | 'free' | 'mine' | 'attention'

/** Whether a board, by its meta, passes `filter`. */
export function matchesBoardFilter(meta: Pick<BoardRowMeta, 'tone'>, filter: BoardFilter): boolean {
  if (filter === 'free') return meta.tone === 'free'
  if (filter === 'mine') return meta.tone === 'mine'
  if (filter === 'attention') return meta.tone === 'problem'
  return true
}
