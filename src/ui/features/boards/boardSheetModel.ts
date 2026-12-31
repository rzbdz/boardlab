/** Pure derivations of the board sheet: its subtitle, the facts on 概览, the queue and the ports on 连接. */
import type { Board, ModuleInfo, Slot, Waiter } from '../../../shared/types.ts'
import { beforeChinese, formatShortClock, shortLink, type HolderDisplay, type KvItem } from '../../components/index.ts'
import { BOARD_MODE_LABEL, boardControlLabel, holderOn, type BoardRowMeta } from './boardState.ts'

/** The line under the board's name: product and where it sits. */
export function boardSheetSubtitle(board: Board): string {
  return board.remote
    ? `${board.product ?? '型号未知'}，远端 ${board.remote.peerLabel}${board.remote.remoteSlot !== null ? `，槽位 ${board.remote.remoteSlot}` : ''}`
    : `${board.product ?? '型号未知'}，槽位 ${board.slot ?? '—'}`
}

/** 状态, 用途, 模式 and 异常 on 概览. */
export function boardStatusItems(board: Board, meta: Pick<BoardRowMeta, 'problem'>, you: string): KvItem[] {
  const holder = board.lease ? holderOn(board, board.lease.holder, you) : null
  return [
    {
      label: '状态',
      value: board.lease && holder
        ? `${beforeChinese(holder.label)}在用（自 ${formatShortClock(board.lease.startedAt)}）`
        : '空闲',
      title: holder?.tooltip,
    },
    ...(board.lease ? [{ label: '用途', value: board.lease.purpose || '未填写' }] : []),
    { label: '模式', value: BOARD_MODE_LABEL[board.mode] },
    ...(meta.problem ? [{ label: '异常', value: meta.problem, problem: true }] : []),
  ]
}

/** One place in a board's queue. */
export interface BoardQueueEntry {
  waiter: Waiter
  /** 1 for the next to get the lock. */
  position: number
  who: HolderDisplay
  /** The purpose, or 等待使用 when none was given. */
  purpose: string
}

/** The board's queue in order. */
export function boardQueueEntries(board: Board, you: string): BoardQueueEntry[] {
  return board.waiters.map((waiter, index) => ({
    waiter,
    position: index + 1,
    who: holderOn(board, waiter.holder, you),
    purpose: waiter.purpose || '等待使用',
  }))
}

/** 控制方式, then the serial and download port of each die, on 连接. */
export function boardConnectionItems(board: Board, slot: Slot | undefined, modules: ModuleInfo[]): KvItem[] {
  const items: KvItem[] = [
    { label: '控制方式', value: boardControlLabel(board, slot, modules) },
  ]
  if (!board.chips.length) {
    items.push({ label: '串口', value: '没有登记串口', problem: true })
    return items
  }
  for (const chip of board.chips) {
    const prefix = board.chips.length > 1 ? `${chip.die} ` : ''
    const serialText = board.remote
      ? (chip.online ? '远端串口' : '离线')
      : chip.serialPath
        ? shortLink(chip.serialPath)
        : '—'
    const serialIssue = !chip.online
      ? '（没连上）'
      : chip.gateError
        ? '（闸门未生效）'
        : ''
    items.push({
      label: `${prefix}串口`,
      value: `${serialText}${serialIssue}`,
      mono: true,
      problem: !chip.online || !!chip.gateError,
      title: chip.gateError ?? chip.serialPath ?? undefined,
    })
    const dlText = chip.downloadUsbPath
      ? `${board.remote ? '远端 ' : ''}${chip.downloadUsbPath}${chip.usbId ? ` (${chip.usbId})` : ''}`
      : '—'
    items.push({
      label: `${prefix}下载口`,
      value: dlText,
      mono: true,
    })
  }
  return items
}
