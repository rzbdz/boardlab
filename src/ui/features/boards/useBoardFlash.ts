/** The form of the flash / RAM boot dialog: mode, die, partition, file, the fastboot check and the run. */
import { useCallback, useEffect, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import type { SegmentedOption } from '../../components/index.ts'

export type BoardFlashMode = 'flash' | 'boot'

export interface BoardFlashModel {
  /** The modes the board allows: 刷写分区 and RAM 内存启动, as its permissions say. */
  modes: Array<SegmentedOption<BoardFlashMode>>
  mode: BoardFlashMode
  setMode: (mode: BoardFlashMode) => void
  die: string
  setDie: (die: string) => void
  partition: string
  setPartition: (partition: string) => void
  /** Whether to run fastboot reboot after flashing. */
  reboot: boolean
  setReboot: (reboot: boolean) => void
  file: File | null
  setFile: (file: File | null) => void
  /** Whether a flash or boot is running. */
  running: boolean
  /** Whether a fastboot device answered; null before the first check. */
  present: boolean | null
  /** What the last fastboot check found, or that one runs. */
  statusLabel: string
  /** Checks for the fastboot device again. */
  checkStatus: () => Promise<void>
  /** The output of the last run, or why it failed. */
  output: string | null
  canSubmit: boolean
  /** The confirming button's words. */
  submitLabel: string
  /** Uploads the file and flashes or boots it, then toasts and refreshes. */
  submit: () => Promise<void>
}

/** The flash dialog's view model; call it inside the shell. */
export function useBoardFlash(board: Board): BoardFlashModel {
  const { toast, refresh } = useShell()
  const canFlash = !board.remote || board.remote.permissions.flash
  const canBoot = !board.remote || board.remote.permissions.ramBoot
  const [mode, setMode] = useState<BoardFlashMode>(canFlash ? 'flash' : 'boot')
  const [die, setDie] = useState(board.chips[0]?.die ?? 'die0')
  const [partition, setPartition] = useState('boot')
  const [reboot, setReboot] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [running, setRunning] = useState(false)
  const [present, setPresent] = useState<boolean | null>(null)
  const [statusLabel, setStatusLabel] = useState('正在检测 fastboot 状态…')
  const [output, setOutput] = useState<string | null>(null)

  const checkStatus = useCallback(async () => {
    setStatusLabel('检测中…')
    try {
      const s = await api.fastbootStatus(board.name, die)
      setPresent(s.present)
      setStatusLabel(s.present
        ? `fastboot 已就绪（下载口 ${s.usbPath ?? '-'}${s.usbId ? `，${s.usbId}` : ''}）`
        : `未检测到 fastboot 设备（下载口 ${s.usbPath ?? '未登记'}）`)
    } catch (error) {
      setPresent(false)
      setStatusLabel(`检测失败：${(error as Error).message}`)
    }
  }, [board.name, die])

  useEffect(() => {
    void checkStatus()
  }, [checkStatus])

  const modes: Array<SegmentedOption<BoardFlashMode>> = [
    ...(canFlash ? [{ key: 'flash' as const, label: 'Fastboot 刷写分区' }] : []),
    ...(canBoot ? [{ key: 'boot' as const, label: 'RAM 内存启动' }] : []),
  ]

  const submit = async () => {
    if (!file) return
    setRunning(true)
    setOutput(null)
    try {
      const res = mode === 'flash'
        ? await api.flashUpload(board.name, partition.trim(), file, { die, reboot })
        : await api.bootUpload(board.name, file, { die })
      setOutput(res.output || '执行完成')
      toast(mode === 'flash' ? `已刷写 ${board.name} 分区 ${partition.trim()}` : `已内存启动 ${board.name}`)
      void refresh()
    } catch (error) {
      const msg = (error as Error).message
      toast(msg, true)
      setOutput(`失败：${msg}`)
    } finally {
      setRunning(false)
    }
  }

  return {
    modes,
    mode,
    setMode,
    die,
    setDie,
    partition,
    setPartition,
    reboot,
    setReboot,
    file,
    setFile,
    running,
    present,
    statusLabel,
    checkStatus,
    output,
    canSubmit: !running && !!file && !(mode === 'flash' && (!partition.trim() || !canFlash)) && !(mode === 'boot' && !canBoot),
    submitLabel: running ? '执行中…' : mode === 'flash' ? '开始刷写' : '开始启动',
    submit,
  }
}
