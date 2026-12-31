/** Pure helpers for board status, slot capabilities, problems, and display strings. */
import type { Board, ModuleInfo, Slot } from '../../../shared/types.ts'
import { beforeChinese, displayHolder, type HolderDisplay, type SlotTone } from '../../components/index.ts'

export const BOARD_MODE_LABEL: Record<Board['mode'], string> = {
  unknown: '状态未知',
  normal: '已复位',
  resetting: '复位中',
  fastboot: 'fastboot 模式',
}

/** A holder shown on one board: runs of one client in its lease and queue are told apart by session. */
export function holderOn(board: Board, holder: string, you: string): HolderDisplay {
  const together = [...(board.lease ? [board.lease.holder] : []), ...board.waiters.map(waiter => waiter.holder)]
  return displayHolder(holder, you, together, { remote: Boolean(board.remote) })
}

/** The tone of a registered board: never `empty`, so it fits both `SlotGlyph` and `StatusDot`. */
export type BoardTone = Exclude<SlotTone, 'empty'>

export interface BoardRowMeta {
  tone: BoardTone
  stateLabel: string
  stateTooltip?: string
  secondaryLine: string
  problem: string | null
  mine: boolean
  queuePosition: number
  hasOnlineSerial: boolean
  canControl: boolean
  canReset: boolean
  canFastboot: boolean
  canConsole: boolean
  canSteal: boolean
  canFlash: boolean
  canBoot: boolean
  slot: Slot | undefined
  glyphText: string
}

export interface BoardArtwork {
  key: string
  large: string
  icon: string
}

const BOARD_ARTWORK: Record<string, BoardArtwork> = {
  generic: { key: 'generic', large: 'assets/board-generic.svg', icon: 'assets/board-generic.svg' },
  compact: { key: 'compact', large: 'assets/board-compact.svg', icon: 'assets/board-compact.svg' },
  carrier: { key: 'carrier', large: 'assets/board-carrier.svg', icon: 'assets/board-carrier.svg' },
  evb: { key: 'evb', large: 'assets/board-evb.svg', icon: 'assets/board-evb.svg' },
  compute: { key: 'compute', large: 'assets/board-compute.svg', icon: 'assets/board-compute.svg' },
}

const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Select artwork from public board identity fields, with a safe generic fallback for unknown products. */
export function boardArtwork(product: string | null | undefined, soc?: string | null): BoardArtwork {
  if (!product) return BOARD_ARTWORK.generic
  const model = normalized(product)
  const family = normalized(soc ?? '')
  if (model.includes('musecard') && (!family || family.startsWith('k1'))) return BOARD_ARTWORK.compute
  if ((model.includes('bapif3') || model.includes('bpif3')) && (!family || family.startsWith('k1'))) return BOARD_ARTWORK.compact
  if ((model.includes('picodeb1') || model.includes('com260')) && (!family || family.startsWith('k3'))) return BOARD_ARTWORK.carrier
  if (model.includes('evb') && !model.includes('k1') && (!family || family.startsWith('k3'))) return BOARD_ARTWORK.evb
  return BOARD_ARTWORK.generic
}

export function boardProblem(board: Board): string | null {
  if (board.remote && !board.remote.connected) return '远端已断连'
  if (!board.chips.length) return '没有登记串口'
  const offline = board.chips.find(c => !c.online)
  if (offline) return `${offline.die} 串口没连上`
  const gate = board.chips.find(c => c.online && c.gateError)
  if (gate) return `${gate.die} 串口闸门未生效`
  return null
}

/** Short visual identity used by Modern board cards and the board detail header. */
export function boardCardInitials(board: Board, fallback: string): string {
  const compact = board.name.replace(/[^a-z0-9]/gi, '').slice(0, 2)
  return (compact || fallback).toUpperCase()
}

/** Stable colour variation for the card identity mark, independent of lease state. */
export function boardCardPalette(board: Board): `palette-${1 | 2 | 3 | 4 | 5 | 6}` {
  let hash = 0
  for (const character of board.name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return `palette-${(hash % 6) + 1}` as `palette-${1 | 2 | 3 | 4 | 5 | 6}`
}

export interface BoardHostCardGroup {
  key: string
  label: string
  boards: Board[]
}

export function boardHostLabel(board: Board): string {
  return board.remote?.peerLabel ?? '本机工作台'
}

/** Group cards by the host shown in the Modern board wall, preserving stable slot order. */
export function groupBoardsByHost(boards: Board[]): BoardHostCardGroup[] {
  const groups = new Map<string, BoardHostCardGroup>()
  for (const board of boards) {
    const key = boardHostLabel(board)
    const group = groups.get(key) ?? { key, label: key, boards: [] }
    group.boards.push(board)
    groups.set(key, group)
  }
  return [...groups.values()]
    .map(group => ({
      ...group,
      boards: [...group.boards].sort((a, b) =>
        ((a.remote?.remoteSlot ?? a.slot ?? Infinity) - (b.remote?.remoteSlot ?? b.slot ?? Infinity))
        || a.name.localeCompare(b.name),
      ),
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export function getBoardRowMeta(board: Board, slots: Slot[], you: string): BoardRowMeta {
  const remote = board.remote ?? null
  const slot = !remote && board.slot !== null ? slots.find(item => item.slot === board.slot) : undefined
  const mine = board.lease?.holder === you
  const queuePosition = board.waiters.findIndex(w => w.holder === you)
  const hasOnlineSerial = board.chips.some(c => c.online) && (!remote || remote.connected)
  const hasDownloadPort = board.chips.some(c => Boolean(c.downloadUsbPath))
  const canControl = !remote || (remote.connected && remote.permissions.control)
  const canReset = remote ? (remote.connected && remote.permissions.control && remote.canReset) : !!slot?.canReset
  const canFastboot = remote ? (remote.connected && remote.permissions.control && remote.canFastboot) : !!slot?.canFastboot
  const canConsole = hasOnlineSerial && (!remote || remote.permissions.consoleRead)
  const canSteal = !remote || (remote.connected && remote.permissions.control && remote.permissions.steal)
  const canFlash = hasDownloadPort && (!remote || (remote.connected && remote.permissions.flash))
  const canBoot = hasDownloadPort && (!remote || (remote.connected && remote.permissions.ramBoot))
  const problem = boardProblem(board)

  let tone: BoardTone
  let stateLabel: string
  let stateTooltip: string | undefined

  if (problem) {
    tone = 'problem'
    stateLabel = problem
  } else if (mine) {
    tone = 'mine'
    stateLabel = board.waiters.length ? `你在用，${board.waiters.length} 人排队` : '你在用'
  } else if (board.lease) {
    tone = 'other'
    const holder = holderOn(board, board.lease.holder, you)
    stateTooltip = holder.tooltip
    const queueSuffix = queuePosition >= 0
      ? `，你排第 ${queuePosition + 1} 位`
      : board.waiters.length > 0
        ? `，${board.waiters.length} 人排队`
        : ''
    stateLabel = `${beforeChinese(holder.label)}在用${queueSuffix}`
  } else {
    tone = 'free'
    stateLabel = '空闲'
  }

  const productText = board.product ?? '型号未知'
  const locationText = remote
    ? `远端 ${remote.peerLabel}${remote.remoteSlot !== null ? `，槽位 ${remote.remoteSlot}` : ''}`
    : `槽位 ${board.slot ?? '—'}${slot?.label ? `（${slot.label}）` : ''}`

  let secondaryLine: string
  if (board.lease && !problem) {
    const holder = holderOn(board, board.lease.holder, you)
    secondaryLine = board.lease.purpose
      ? `${productText}，${holder.label}：${board.lease.purpose}`
      : `${productText}，${locationText}`
  } else {
    secondaryLine = `${productText}，${locationText}`
  }

  const glyphText = remote
    ? (remote.remoteSlot !== null ? String(remote.remoteSlot) : remote.peerLabel.slice(0, 2).toUpperCase())
    : board.slot !== null
      ? String(board.slot)
      : '—'

  return {
    tone,
    stateLabel,
    stateTooltip,
    secondaryLine,
    problem,
    mine,
    queuePosition,
    hasOnlineSerial,
    canControl,
    canReset,
    canFastboot,
    canConsole,
    canSteal,
    canFlash,
    canBoot,
    slot,
    glyphText,
  }
}

export const LOCAL_GROUP_KEY = 'local'
export const LOCAL_GROUP_LABEL = '本机工作台'

/** The boards of one host on the boards page: this bench, or one peer of a remote module. */
export interface BoardGroup {
  key: string
  label: string
  /** Set only when another group has the same label, so the two can be told apart. */
  hint: string | null
  boards: Board[]
}

/**
 * Groups boards by host, keeping the order they come in. A peer is keyed by its module and peer id, never by its
 * label, which peers can share and which can change. A module that sends no peer id is grouped by label instead.
 */
export function groupBoards(boards: Board[]): BoardGroup[] {
  const groups = new Map<string, BoardGroup>()
  for (const board of boards) {
    const remote = board.remote
    const key = !remote
      ? LOCAL_GROUP_KEY
      : JSON.stringify(remote.peerId ? ['peer', remote.moduleId, remote.peerId] : ['peer-label', remote.moduleId, remote.peerLabel])
    let group = groups.get(key)
    if (!group) {
      group = { key, label: remote ? remote.peerLabel : LOCAL_GROUP_LABEL, hint: remote ? remote.peerId || remote.moduleId : null, boards: [] }
      groups.set(key, group)
    }
    group.boards.push(board)
  }
  const list = [...groups.values()]
  const labelCount = new Map<string, number>()
  for (const group of list) labelCount.set(group.label, (labelCount.get(group.label) ?? 0) + 1)
  return list.map(group => ({ ...group, hint: (labelCount.get(group.label) ?? 0) > 1 ? group.hint : null }))
}

export function boardControlLabel(board: Board, slot: Slot | undefined, modules?: ModuleInfo[]): string {
  if (board.remote) return `远端节点 ${board.remote.peerLabel}${board.remote.remoteSlot !== null ? `（槽位 ${board.remote.remoteSlot}）` : ''}`
  if (!slot) return '未绑定控制槽位'
  const modName = modules?.find(m => m.manifest.id === slot.module)?.manifest.name ?? slot.module
  const name = slot.label || modName
  return slot.canFastboot ? name : `${name}（只能复位）`
}
