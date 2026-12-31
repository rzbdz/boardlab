/** What the scan page says about slots, the scan action, proposals and results: pure, for the page and its overrides. */
import type { Board, Proposal, ScanRow, Slot } from '../../../shared/types.ts'
import { beforeChinese, displayHolder, inChinese, shortLink, type SlotTone } from '../../components/index.ts'

export const PROPOSAL_KIND_LABELS: Record<Proposal['kind'], string> = {
  'new-board': '新板',
  'replace-board': '换板',
  'serial-moved': '串口变化',
  'download-moved': '下载口变化',
  'product-changed': '型号变化',
  'slot-empty': '空槽位',
}

/** Whether a proposal registers a new board, which needs a name. */
export function proposalNeedsName(item: Proposal): boolean {
  return item.kind === 'new-board'
}

/** The name the scan suggests for a new board, or empty. */
export function defaultProposalName(item: Proposal): string {
  return item.kind === 'new-board' && typeof item.change.name === 'string' ? item.change.name : ''
}

/** How the scan page shows one slot in the selection list. */
export interface ScanSlotInfo {
  /** The board's name, or 槽位 n 空着. */
  title: string
  /** Product, label, 只能复位 and who holds it, joined. */
  meta: string
  tone: SlotTone
  /** Whether someone holds the board's lock, so the slot cannot be scanned. */
  locked: boolean
}

export function scanSlotInfo(slot: Slot, board: Board | undefined, you: string): ScanSlotInfo {
  const locked = !!board?.lease
  const tone: SlotTone = !board
    ? 'empty'
    : locked
      ? (board.lease!.holder === you ? 'mine' : 'other')
      : 'free'
  const metaParts: string[] = []
  if (board?.product) metaParts.push(board.product)
  if (!board && slot.label) metaParts.push(slot.label)
  if (!slot.canFastboot) metaParts.push('只能复位')
  if (locked) {
    const holder = displayHolder(board!.lease!.holder, you).label
    metaParts.push(holder === '你' ? '你在用' : `${beforeChinese(holder)}在用`)
  }
  if (!board && metaParts.length === 0) metaParts.push('空槽位')
  return { title: board ? board.name : `槽位 ${slot.slot} 空着`, meta: metaParts.join('，'), tone, locked }
}

/** Why 开始扫描 cannot start: locked boards, or no slot chosen; null when it can. */
export function scanBlockedReason(locked: Board[], you: string, selectedCount: number): string | null {
  if (locked.length === 1) {
    const b = locked[0]!
    const holder = displayHolder(b.lease!.holder, you).label
    return holder === '你'
      ? `${b.name} 正被你加锁，放锁后才能扫描`
      : `${b.name} 正被${inChinese(holder)}加锁，放锁后才能扫描`
  }
  if (locked.length > 1) {
    return `${locked.map(b => b.name).join('、')} 正被加锁，放锁后才能扫描`
  }
  if (selectedCount === 0) return '请至少选择一个槽位'
  return null
}

/** The line under the page title: 正在扫描…, the number of proposals, or nothing. */
export function scanPageSub(running: boolean, proposalCount: number): string | undefined {
  if (running) return '正在扫描…'
  return proposalCount > 0 ? `${proposalCount} 条待处理建议` : undefined
}

/** What the 开始扫描 confirmation says it will do to the slots. */
export function scanConfirmBody(slots: number[]): string {
  return `将锁住槽位 ${slots.join('、')}，停掉所有串口守护进程，逐个切换到 fastboot、加载诊断镜像，结束后复位；只能复位的槽位会被复位两次。扫描期间别人不能使用这些板子。`
}

/** One slot of a finished scan in words. */
export interface ScanRowSummary {
  /** The product found, and the board it is registered as. */
  title: string
  /** One text per chip: die (when several), serial port, download port, 待确认. */
  chips: string[]
  /** Problems the scan noted for the slot. */
  flags: string[]
  /** `chips` and `flags` joined, as the built-in row shows them. */
  meta: string
}

export function summarizeScanRow(row: ScanRow): ScanRowSummary {
  const product = row.chips.find(c => c.product)?.product ?? (row.chips.length ? '型号未知' : '没有发现板子')
  const title = row.board ? `${product}（已登记为 ${row.board}）` : product
  const chips = row.chips.map(chip => {
    const pieces: string[] = []
    if (row.chips.length > 1) pieces.push(chip.die)
    if (chip.serialPath) pieces.push(`串口 ${shortLink(chip.serialPath)}`)
    if (chip.downloadUsbPath) pieces.push(`下载口 ${chip.downloadUsbPath}`)
    if (chip.pending) pieces.push('待确认')
    return pieces.join('，')
  }).filter(Boolean)
  return { title, chips, flags: row.flags, meta: [...chips, ...row.flags].join('；') }
}
