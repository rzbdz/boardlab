/** Unified Fastboot partition flash / RAM boot dialog for local and remote boards. */
import type { Board } from '../../../shared/types.ts'
import { Button, Dialog, Field, Segmented, StatusDot } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { useBoardFlash } from './useBoardFlash.ts'

export interface BoardFlashStatusProps {
  /** Whether a fastboot device answered; null before the first check. */
  present: boolean | null
  /** What the check found. */
  label: string
  /** Whether a flash or boot is running, which blocks a new check. */
  running: boolean
  onCheck: () => void
}

/** The fastboot device check and 刷新检测. */
export const BoardFlashStatus = overridable('BoardFlashStatus', function BoardFlashStatus({ present, label, running, onCheck }: BoardFlashStatusProps) {
  return (
    <div className="flash-status-row">
      <StatusDot tone={present ? 'free' : 'other'} label={label} />
      <Button disabled={running} onClick={onCheck}>刷新检测</Button>
    </div>
  )
})

export interface BoardFlashOutputProps {
  /** The output of the last run, or why it failed. */
  output: string
}

/** 执行输出 of the last flash or boot. */
export const BoardFlashOutput = overridable('BoardFlashOutput', function BoardFlashOutput({ output }: BoardFlashOutputProps) {
  return (
    <div>
      <span className="field-label">执行输出</span>
      <pre className="flash-output">{output}</pre>
    </div>
  )
})

export interface BoardFlashDialogProps {
  board: Board
  onClose: () => void
}

export const BoardFlashDialog = overridable('BoardFlashDialog', function BoardFlashDialog({ board, onClose }: BoardFlashDialogProps) {
  const flash = useBoardFlash(board)
  const { mode, running } = flash

  return (
    <Dialog
      title={`刷写 / 启动 ${board.name}`}
      description="通过 boardd 统一接口检测并操作本地或远端 fastboot 设备。"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>关闭</Button>
          <Button variant="primary" disabled={!flash.canSubmit} onClick={() => void flash.submit()}>
            {flash.submitLabel}
          </Button>
        </>
      )}
    >
      <div className="stack-16">
        <BoardFlashStatus present={flash.present} label={flash.statusLabel} running={running} onCheck={() => void flash.checkStatus()} />

        {flash.modes.length > 1 && (
          <Segmented label="操作模式" options={flash.modes} value={mode} onChange={flash.setMode} />
        )}

        {board.chips.length > 1 && (
          <Field label="目标芯片" htmlFor="flash-die">
            <select id="flash-die" className="input" value={flash.die} disabled={running} onChange={e => flash.setDie(e.target.value)}>
              {board.chips.map(c => <option key={c.die} value={c.die}>{c.die}</option>)}
            </select>
          </Field>
        )}

        {mode === 'flash' && (
          <>
            <Field label="目标分区名" htmlFor="flash-partition">
              <input
                id="flash-partition"
                className="input"
                value={flash.partition}
                disabled={running}
                onChange={e => flash.setPartition(e.target.value)}
                placeholder="例如：boot、rootfs、uboot"
              />
            </Field>
            <label className="check-row">
              <input type="checkbox" checked={flash.reboot} disabled={running} onChange={e => flash.setReboot(e.target.checked)} />
              <span>刷写完成后自动执行 fastboot reboot</span>
            </label>
          </>
        )}

        <Field
          label={mode === 'flash' ? '分区镜像文件' : '内核镜像文件（启用默认引导固件模块时自动附带 FSBL 与 U-Boot）'}
          htmlFor="flash-file"
        >
          <input
            id="flash-file"
            type="file"
            className="input"
            disabled={running}
            onChange={e => flash.setFile(e.target.files?.[0] ?? null)}
          />
        </Field>

        {flash.output && <BoardFlashOutput output={flash.output} />}
      </div>
    </Dialog>
  )
})
