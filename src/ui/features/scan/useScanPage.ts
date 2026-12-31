/** The scan page's state and operations, for `ScanPage` and for an override that lays the page out anew. */
import { useMemo, useState } from 'react'
import type { Board, Proposal, Scan, Slot } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { scanBlockedReason, scanConfirmBody, scanPageSub, scanSlotInfo, type ScanSlotInfo } from './scanText.ts'

/** One slot in the selection list, ready to show. */
export interface ScanSlotItem extends ScanSlotInfo {
  slot: Slot
  /** The board registered in the slot, if any. */
  board: Board | null
  /** Whether the slot is chosen for the next scan. */
  checked: boolean
  /** Whether it cannot be chosen now: a scan is running or the board is locked. */
  disabled: boolean
}

export interface ScanPageView {
  /** Every slot by number. */
  slots: ScanSlotItem[]
  /** Chooses or unchooses a slot; does nothing for a disabled one. */
  toggleSlot: (slot: number) => void
  /** The chosen slots that can be scanned, by number. */
  selected: number[]
  /** The running or last scan. */
  scan: Scan | null
  running: boolean
  /** Pending proposals of the last scan. */
  proposals: Proposal[]
  /** The line under the title: 正在扫描… or the number of proposals. */
  sub: string | undefined
  /** Whether an operation of the page is running; every action waits for it. */
  busy: boolean
  /** Whether 开始扫描 can start a scan, apart from `busy`. */
  canStart: boolean
  /** Why it cannot: locked boards or no slot chosen. */
  blockedReason: string | null
  /** Whether the K3 diagnostic firmware is missing, so products cannot be read. */
  firmwareMissing: boolean
  /** Asks to confirm, then scans the chosen slots. */
  start: () => void
  /** Cancels the running scan. */
  cancel: () => void
  /** Goes to 模块, where slots come from. */
  openModules: () => void
}

export function useScanPage(): ScanPageView {
  const { state, you, busy, run, confirm, navigate } = useShell()
  const [chosen, setChosen] = useState<number[]>(() =>
    state.slots
      .filter(slot => !state.boards.some(b => b.slot === slot.slot && !!b.lease))
      .map(slot => slot.slot),
  )

  const sortedSlots = useMemo(() => [...state.slots].sort((a, b) => a.slot - b.slot), [state.slots])
  const lockedSlotSet = useMemo(
    () => new Set(state.boards.filter(b => b.slot !== null && !!b.lease).map(b => b.slot!)),
    [state.boards],
  )
  const selectableSlots = useMemo(
    () => new Set(sortedSlots.map(s => s.slot).filter(s => !lockedSlotSet.has(s))),
    [sortedSlots, lockedSlotSet],
  )
  const selected = useMemo(() => chosen.filter(slot => selectableSlots.has(slot)), [chosen, selectableSlots])

  const scan = state.scan
  const running = scan?.status === 'running'
  const locked = useMemo(() => state.boards.filter(board => !!board.lease), [state.boards])
  const firmwareMissing = !state.firmware.some(item => item.soc === 'k3' && item.purpose === 'minor-board-info')
  const blockedReason = useMemo(() => scanBlockedReason(locked, you, selected.length), [locked, you, selected.length])

  const slots = sortedSlots.map((slot): ScanSlotItem => {
    const board = state.boards.find(item => item.slot === slot.slot) ?? null
    const info = scanSlotInfo(slot, board ?? undefined, you)
    return {
      ...info,
      slot,
      board,
      checked: !info.locked && selected.includes(slot.slot),
      disabled: running || info.locked,
    }
  })

  const toggleSlot = (slotNum: number) => {
    if (running || lockedSlotSet.has(slotNum)) return
    setChosen(prev => {
      const current = prev.filter(s => selectableSlots.has(s))
      return current.includes(slotNum)
        ? current.filter(s => s !== slotNum)
        : [...current, slotNum].sort((a, b) => a - b)
    })
  }

  return {
    slots,
    toggleSlot,
    selected,
    scan,
    running,
    proposals: state.proposals,
    sub: scanPageSub(running, state.proposals.length),
    busy,
    canStart: selected.length > 0 && locked.length === 0,
    blockedReason,
    firmwareMissing,
    start: () => confirm({
      title: '开始扫描',
      action: '开始扫描',
      toastLabel: '已开始扫描',
      body: scanConfirmBody(selected),
      run: () => api.scan(selected),
    }),
    cancel: () => {
      if (scan) void run('已请求取消扫描', () => api.cancelScan(scan.id))
    },
    openModules: () => navigate('modules'),
  }
}
