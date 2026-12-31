/** One module source as a row: name, address, last sync or its error, the enable switch and the ⋯ menu. */
import type { ModuleSource } from '../../../shared/types.ts'
import { IconMore, Menu, Row, Switch, type MenuItem } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface SourceRowProps {
  source: ModuleSource
  /** The name with Chinese parentheses. */
  name: string
  /** The address, shortened in the middle. */
  address: string
  /** The last error, when the last sync was, or 还没同步. */
  syncLabel: string
  busy: boolean
  onToggle: (enabled: boolean) => void
  onSync: () => void
  /** Opens the form; absent for a built-in source. */
  onEdit?: () => void
  /** Deletes the source after a confirmation; absent for a built-in source. */
  onRemove?: () => void
}

export const SourceRow = overridable('SourceRow', function SourceRow(props: SourceRowProps) {
  const { source, name, busy, onEdit, onRemove } = props
  const items: MenuItem[] = [{ label: '同步', disabled: busy, onSelect: props.onSync }]
  if (onEdit) items.push({ label: '编辑', disabled: busy, onSelect: onEdit })
  if (onRemove) items.push({ kind: 'separator' }, { label: '删除', danger: true, disabled: busy, onSelect: onRemove })

  return (
    <Row
      className={`mod-row ${source.enabled ? '' : 'is-disabled'}`.trim()}
      data-source-id={source.id}
    >
      <div className="mod-row-main">
        <div className="mod-row-title-line">
          <span className="mod-row-name">{name}</span>
          {source.builtin && <span className="mod-row-ver">内置</span>}
        </div>
        <div className="mod-row-desc mono" title={source.url}>
          {props.address}
        </div>
      </div>
      <div
        className={`mod-source-sync ${source.lastError ? 'is-error' : ''}`.trim()}
        title={source.lastError ?? undefined}
      >
        {props.syncLabel}
      </div>
      <div className="mod-row-actions">
        <Switch
          checked={source.enabled}
          disabled={busy || source.builtin}
          label={source.enabled ? `停用 ${name}` : `启用 ${name}`}
          onChange={props.onToggle}
        />
        <Menu
          items={items}
          trigger={({ toggle, ref }) => (
            <button
              ref={ref}
              type="button"
              className="icon-btn"
              aria-label={`${name} 更多操作`}
              onClick={toggle}
            >
              <IconMore size={16} />
            </button>
          )}
        />
      </div>
    </Row>
  )
})
