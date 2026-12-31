/** Sources list view: the module sources as rows, and its empty state. */
import type { ModuleSource } from '../../../shared/types.ts'
import { Button, EmptyState, GroupedList, Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { SourceRow } from './SourceRow.tsx'
import { useSourcesList } from './useSourcesList.ts'

export interface SourcesEmptyProps {
  /** Opens the form to add a source. */
  onAdd: () => void
}

export const SourcesEmpty = overridable('SourcesEmpty', function SourcesEmpty({ onAdd }: SourcesEmptyProps) {
  return (
    <Panel>
      <EmptyState
        title="还没有模块来源"
        description="添加包含 registry.json 的软件源后，即可从模块市场安装模块。"
        action={<Button variant="primary" onClick={onAdd}>添加来源</Button>}
      />
    </Panel>
  )
})

export interface SourcesListProps {
  sources: ModuleSource[]
  /** Opens the form to add a source. */
  onAdd: () => void
  /** Opens the form for this source. */
  onEdit: (source: ModuleSource) => void
  /** Reads the sources again after a change. */
  onReload: () => Promise<void>
}

export const SourcesList = overridable('SourcesList', function SourcesList({ sources, onAdd, onEdit, onReload }: SourcesListProps) {
  const list = useSourcesList(sources, onReload)

  if (sources.length === 0) return <SourcesEmpty onAdd={onAdd} />

  return (
    <Panel>
      <GroupedList>
        {list.rows.map(row => (
          <SourceRow
            key={row.source.id}
            source={row.source}
            name={row.name}
            address={row.address}
            syncLabel={row.syncLabel}
            busy={list.busy}
            onToggle={enabled => list.toggle(row, enabled)}
            onSync={() => list.sync(row.source)}
            onEdit={row.source.builtin ? undefined : () => onEdit(row.source)}
            onRemove={row.source.builtin ? undefined : () => list.remove(row.source)}
          />
        ))}
      </GroupedList>
    </Panel>
  )
})
