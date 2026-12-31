/** Single expandable history entry row: time gutter, avatar, 2-line summary, duration, steps and tech disclosure. */
import { Avatar, Disclosure, IconChevronDown, IconChevronRight, IconModules, IconRadar, KvList } from '../../components/index.ts'
import type { HistoryEntry, HistoryStep } from './historyModel.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface HistoryEntryRowProps {
  entry: HistoryEntry
  /** Whether the steps and technical details are shown. */
  expanded: boolean
  onToggle: () => void
}

/** The parts of a row that show one entry. */
export interface HistoryEntryPartProps {
  entry: HistoryEntry
}

export interface HistoryEntryStepsProps {
  /** The entry's steps, oldest first; `fail` marks a step that went wrong. */
  steps: HistoryStep[]
}

export const EntryAvatar = overridable('EntryAvatar', function EntryAvatar({ entry }: HistoryEntryPartProps) {
  if (entry.avatarKind === 'scan') {
    return (
      <span className="hist-avatar-icon" aria-hidden="true">
        <IconRadar size={15} />
      </span>
    )
  }
  if (entry.avatarKind === 'system') {
    return (
      <span className="hist-avatar-icon" aria-hidden="true">
        <IconModules size={15} />
      </span>
    )
  }
  return <Avatar name={entry.avatarName} size="md" agent={entry.avatarKind === 'agent'} />
})

/** The entry's title and its one line of summary and error. */
export const HistoryEntrySummary = overridable('HistoryEntrySummary', function HistoryEntrySummary({ entry }: HistoryEntryPartProps) {
  const hasSub = !!(entry.summary || entry.errorSummary)
  return (
    <div className="hist-main">
      <div className="hist-title">{entry.title}</div>
      {hasSub && (
        <div className="hist-sub">
          {entry.summary}
          {entry.errorSummary && (
            <span className="hist-err">
              {entry.summary ? `，${entry.errorSummary}` : entry.errorSummary}
            </span>
          )}
        </div>
      )}
    </div>
  )
})

export const HistoryEntrySteps = overridable('HistoryEntrySteps', function HistoryEntrySteps({ steps }: HistoryEntryStepsProps) {
  return (
    <div className="hist-steps">
      {steps.map(step => (
        <div key={step.key} className={`hist-step ${step.fail ? 'is-fail' : ''}`.trim()}>
          <time className="hist-step-time">{step.time}</time>
          <span className="hist-step-action">{step.action}</span>
          {(step.detail || step.error) && (
            <span className="hist-step-detail">
              {step.detail}
              {step.error && (
                <span className="hist-err">
                  {step.detail ? `：${step.error}` : step.error}
                </span>
              )}
            </span>
          )}
        </div>
      ))}
    </div>
  )
})

/** What an expanded entry shows under its row: the steps and the technical details. */
export const HistoryEntryDetail = overridable('HistoryEntryDetail', function HistoryEntryDetail({ entry }: HistoryEntryPartProps) {
  return (
    <div className="hist-detail">
      {entry.steps.length > 0 && <HistoryEntrySteps steps={entry.steps} />}
      <Disclosure summary="技术详情">
        <KvList items={entry.techDetails} />
      </Disclosure>
    </div>
  )
})

export const HistoryEntryRow = overridable('HistoryEntryRow', function HistoryEntryRow({ entry, expanded, onToggle }: HistoryEntryRowProps) {
  return (
    <div className="hist-row" data-entry-id={entry.id}>
      <button
        type="button"
        className="hist-head"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <time className="hist-gutter">{entry.clock}</time>
        <EntryAvatar entry={entry} />
        <HistoryEntrySummary entry={entry} />
        <div className={`hist-right ${entry.active ? 'is-active' : ''}`.trim()}>
          {entry.rightLabel && <span>{entry.rightLabel}</span>}
          {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </div>
      </button>

      {expanded && <HistoryEntryDetail entry={entry} />}
    </div>
  )
})
