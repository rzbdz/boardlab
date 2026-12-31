/** Under the slot list: what a scan does, the missing firmware warning, and 开始扫描 / 取消扫描 with why it is blocked. */
import { Button } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface ScanActionProps {
  /** Whether a scan is running: 取消扫描 instead of 开始扫描. */
  running: boolean
  /** Whether an operation of the page is running; both buttons wait for it. */
  busy: boolean
  /** Whether 开始扫描 can start a scan, apart from `busy`. */
  canStart: boolean
  /** Why it cannot; shown next to the button when no scan runs. */
  blockedReason: string | null
  /** Whether the K3 diagnostic firmware is missing. */
  firmwareMissing: boolean
  /** Asks to confirm with what the scan will do, then starts it. */
  onStart: () => void
  onCancel: () => void
}

export const ScanAction = overridable('ScanAction', function ScanAction({
  running,
  busy,
  canStart,
  blockedReason,
  firmwareMissing,
  onStart,
  onCancel,
}: ScanActionProps) {
  return (
    <div className="scan-footer-box">
      <p className="scan-desc">
        逐个槽位进入 fastboot 识别串口和下载口并恢复正常启动（只能复位的槽位改按复位），不烧录也不改板上配置。
      </p>
      {firmwareMissing && (
        <p className="scan-warn">
          未找到 K3 诊断固件，本次只能识别串口和下载口，读不到型号。
        </p>
      )}
      <div className="scan-action-row">
        {running ? (
          <Button variant="danger" disabled={busy} onClick={onCancel}>
            取消扫描
          </Button>
        ) : (
          <Button variant="primary" disabled={busy || !canStart} onClick={onStart}>
            开始扫描
          </Button>
        )}
        {!running && blockedReason && (
          <span className="scan-reason">{blockedReason}</span>
        )}
      </div>
    </div>
  )
})
