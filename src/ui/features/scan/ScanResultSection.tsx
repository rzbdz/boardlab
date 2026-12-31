/** Live scan steps while running and last scan result with raw evidence behind a Disclosure. */
import type { Scan, ScanRow } from '../../../shared/types.ts'
import {
  EmptyState,
  GroupedList,
  Panel,
  Row,
  SlotGlyph,
  StatusDot,
  formatDuration,
  formatFriendlyDateTime,
  formatTime,
  shortenLinks,
} from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { ScanEvidence } from './ScanEvidence.tsx'
import { summarizeScanRow, type ScanRowSummary } from './scanText.ts'
import { useScanEvidence } from './useScanEvidence.ts'

export interface ScanResultSectionProps {
  /** The running or last scan; null before the first. */
  scan: Scan | null
}

/** A running or finished scan. */
export interface ScanStateSectionProps {
  scan: Scan
}

/** Empty: the section before any scan. */
export interface ScanResultEmptyProps {}

export interface ScanResultRowProps {
  row: ScanRow
  /** The row in words (`summarizeScanRow(row)`). */
  summary: ScanRowSummary
}

export interface ScanResultChipsProps {
  /** One text per chip found: die, serial port, download port, 待确认. */
  chips: string[]
  /** Problems the scan noted for the slot; the built-in part shows the line as a warning when there are any. */
  flags: string[]
}

export const ScanResultEmpty = overridable('ScanResultEmpty', function ScanResultEmpty(_props: ScanResultEmptyProps) {
  return (
    <section>
      <div className="section-label">上次扫描</div>
      <Panel>
        <EmptyState description="还没有扫描记录。" />
      </Panel>
    </section>
  )
})

/** The scan in progress: its slots and each step as it happens. */
export const ScanRunningSection = overridable('ScanRunningSection', function ScanRunningSection({ scan }: ScanStateSectionProps) {
  return (
    <section>
      <div className="scan-section-head">
        <div className="section-label">正在扫描槽位 {scan.scope.join('、')}</div>
        <StatusDot tone="mine" label="进行中" />
      </div>
      <Panel padded>
        {scan.steps.length === 0 ? (
          <div className="scan-muted">正在准备扫描…</div>
        ) : (
          <ol className="scan-steps" aria-live="polite">
            {scan.steps.map(step => (
              <li key={step.seq} className="scan-step-item">
                <time className="scan-step-time">{formatTime(step.at, false)}</time>
                <span className="scan-step-slot">{step.slot !== null ? `槽位 ${step.slot}` : '全局'}</span>
                <span className="scan-step-text">{shortenLinks(step.summary)}</span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </section>
  )
})

/** What the scan found on one slot's chips, and the problems it noted. */
export const ScanResultChips = overridable('ScanResultChips', function ScanResultChips({ chips, flags }: ScanResultChipsProps) {
  return (
    <div className={`scan-row-meta ${flags.length > 0 ? 'is-warn' : ''}`.trim()}>
      {[...chips, ...flags].join('；')}
    </div>
  )
})

export const ScanResultRow = overridable('ScanResultRow', function ScanResultRow({ row, summary }: ScanResultRowProps) {
  return (
    <Row className="scan-result-row">
      <SlotGlyph label={row.slot} tone={row.chips.length ? 'free' : 'empty'} />
      <div className="scan-row-main">
        <div className="scan-row-title">{summary.title}</div>
        {summary.meta && <ScanResultChips chips={summary.chips} flags={summary.flags} />}
      </div>
    </Row>
  )
})

/** The last scan: when and how long, how it ended, a row per slot and the raw evidence. */
export const ScanFinishedSection = overridable('ScanFinishedSection', function ScanFinishedSection({ scan }: ScanStateSectionProps) {
  const evidence = useScanEvidence(scan.id)
  const duration = formatDuration(scan.startedAt, scan.finishedAt)
  const statusLabel = scan.status === 'failed' ? '失败' : scan.status === 'cancelled' ? '已取消' : null

  return (
    <section>
      <div className="scan-section-head">
        <div className="section-label">
          上次扫描：{formatFriendlyDateTime(scan.startedAt)}，用时 {duration}
        </div>
        {statusLabel && <StatusDot tone="problem" label={statusLabel} />}
      </div>

      <Panel>
        {scan.message && <div className="scan-notice">{scan.message}</div>}

        {scan.result.length > 0 ? (
          <GroupedList>
            {scan.result.map(row => <ScanResultRow key={row.slot} row={row} summary={summarizeScanRow(row)} />)}
          </GroupedList>
        ) : (
          <EmptyState description="本次扫描没有槽位结果。" />
        )}

        <ScanEvidence {...evidence} />
      </Panel>
    </section>
  )
})

export const ScanResultSection = overridable('ScanResultSection', function ScanResultSection({ scan }: ScanResultSectionProps) {
  if (!scan) return <ScanResultEmpty />
  if (scan.status === 'running') return <ScanRunningSection scan={scan} />
  return <ScanFinishedSection scan={scan} />
})
