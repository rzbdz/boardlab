/** One installed module as a card: icon, name, marks, description and the switch that enables it. */
import type { KeyboardEvent } from 'react'
import type { MarketModuleSourceOffer, ModuleInfo } from '../../../shared/types.ts'
import { isOwnActivationKey, Switch } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { moduleIcon } from './moduleHelpers.tsx'

export interface ModuleCardProps {
  module: ModuleInfo
  /** The update its source offers and the person has not ignored; null without one. */
  update: MarketModuleSourceOffer | null
  /** 本地链接, 本地复制 or 本地目录 with a tooltip, for a module not installed from a source. */
  localBadge: { label: string, title: string } | null
  busy: boolean
  /** Opens the module sheet. */
  onOpen: () => void
  /** Enables or disables the module. */
  onToggle: (enabled: boolean) => void
}

export const ModuleCard = overridable('ModuleCard', function ModuleCard({ module: mod, update, localBadge, busy, onOpen, onToggle }: ModuleCardProps) {
  const m = mod.manifest
  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isOwnActivationKey(event)) {
      event.preventDefault()
      onOpen()
    }
  }
  return (
    <div
      className={`module-card ${mod.enabled ? '' : 'is-disabled'}`.trim()}
      role="button"
      tabIndex={0}
      data-module-id={m.id}
      onClick={onOpen}
      onKeyDown={handleKey}
    >
      <div className="module-card-top">
        <div className="module-card-ident">
          <span className={`module-icon ${mod.enabled ? '' : 'is-off'}`.trim()}>
            {moduleIcon(m.category, m)}
          </span>
          <div className="module-title-wrap">
            <span className="module-name">{m.name}</span>
            {localBadge && (
              <span className="module-local-mark" title={localBadge.title}>
                {localBadge.label}
              </span>
            )}
            {update && (
              <span
                className="module-update-mark"
                title={`可更新到 v${update.latestVersion}`}
              >
                可更新
              </span>
            )}
          </div>
        </div>
        <Switch
          checked={mod.enabled}
          disabled={busy}
          label={mod.enabled ? `停用 ${m.name}` : `启用 ${m.name}`}
          onChange={onToggle}
        />
      </div>
      <p className="module-desc">{m.description || '暂无说明。'}</p>
    </div>
  )
})
