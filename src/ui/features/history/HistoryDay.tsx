/** One day of the history: its heading and its entries in a panel. */
import { Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { HistoryEntryRow } from './HistoryEntryRow.tsx'
import type { HistoryDayGroup } from './historyModel.ts'

export interface HistoryDayProps {
  /** The day's label (今天, 昨天, a date) and its entries, newest first. */
  group: HistoryDayGroup
  isExpanded: (entryId: string) => boolean
  onToggle: (entryId: string) => void
}

export const HistoryDay = overridable('HistoryDay', function HistoryDay({ group, isExpanded, onToggle }: HistoryDayProps) {
  return (
    <section>
      <div className="section-label">{group.label}</div>
      <Panel>
        {group.entries.map(entry => (
          <HistoryEntryRow
            key={entry.id}
            entry={entry}
            expanded={isExpanded(entry.id)}
            onToggle={() => onToggle(entry.id)}
          />
        ))}
      </Panel>
    </section>
  )
})
