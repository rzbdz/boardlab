/** Installed modules view: 2-column calm soft cards with icon, name, one-line description and Switch. */
import type { KeyboardEvent } from 'react'
import type { MarketModule, ModuleInfo } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, EmptyState, Panel, Switch } from '../../components/index.ts'
import { findUpdateOffer, moduleIcon } from './moduleHelpers.tsx'

export function InstalledGrid({
  modules,
  market,
  onSelect,
  onOpenMarket,
  onOpenLocal,
  onReload,
}: {
  modules: ModuleInfo[]
  market: MarketModule[]
  onSelect: (id: string) => void
  onOpenMarket: () => void
  onOpenLocal: () => void
  onReload: () => Promise<void>
}) {
  const { busy, run } = useShell()
  const marketById = new Map(market.map(item => [item.id, item]))

  if (modules.length === 0) {
    return (
      <Panel>
        <EmptyState
          title="还没有已安装的模块"
          description="可以从模块市场安装，或通过本地安装接入本机模块目录。"
          action={(
            <div className="mod-empty-actions">
              <Button variant="primary" onClick={onOpenMarket}>去模块市场</Button>
              <Button onClick={onOpenLocal}>本地安装</Button>
            </div>
          )}
        />
      </Panel>
    )
  }

  const handleCardKey = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect(id)
    }
  }

  return (
    <div className="module-grid">
      {modules.map(mod => {
        const m = mod.manifest
        const updateOffer = findUpdateOffer(mod, marketById)
        return (
          <div
            key={m.id}
            className={`module-card ${mod.enabled ? '' : 'is-disabled'}`.trim()}
            role="button"
            tabIndex={0}
            data-module-id={m.id}
            onClick={() => onSelect(m.id)}
            onKeyDown={event => handleCardKey(event, m.id)}
          >
            <div className="module-card-top">
              <div className="module-card-ident">
                <span className={`module-icon ${mod.enabled ? '' : 'is-off'}`.trim()}>
                  {moduleIcon(m.category, m.id)}
                </span>
                <div className="module-title-wrap">
                  <span className="module-name">{m.name}</span>
                  {updateOffer && (
                    <span
                      className="module-update-mark"
                      title={`可更新到 v${updateOffer.latestVersion}`}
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
                onChange={next => {
                  void run(next ? `已启用 ${m.name}` : `已停用 ${m.name}`, async () => {
                    await api.toggleModule(m.id, next)
                    await onReload()
                  })
                }}
              />
            </div>
            <p className="module-desc">{m.description || '暂无说明。'}</p>
          </div>
        )
      })}
    </div>
  )
}
