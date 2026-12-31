/** Installed modules view: search, category tabs and a grid of soft cards with icon, name, description and Switch. */
import { useMemo, useState, type KeyboardEvent } from 'react'
import type { MarketModule, ModuleInfo, ModuleUpdateItem } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, EmptyState, isOwnActivationKey, Panel, Switch } from '../../components/index.ts'
import { findConflictingEnabledModules, findUpdateOffer, localInstallBadge, moduleIcon } from './moduleHelpers.tsx'
import { installedDiscovery } from './moduleDiscovery.ts'
import { ModuleFilterBar, NoMatches, useModuleFilter } from './ModuleFilter.tsx'
import { overridable } from '../../frontend/overridable.tsx'

export const InstalledGrid = overridable('InstalledGrid', function InstalledGrid({
  modules,
  market,
  updateById,
  onSelect,
  onOpenMarket,
  onOpenLocal,
  onReload,
}: {
  modules: ModuleInfo[]
  market: MarketModule[]
  updateById: Map<string, ModuleUpdateItem>
  onSelect: (id: string) => void
  onOpenMarket: () => void
  onOpenLocal: () => void
  onReload: () => Promise<void>
}) {
  const { busy, run, modulesError, refresh } = useShell()
  const filter = useModuleFilter(installedDiscovery, modules)
  const marketById = useMemo(() => new Map(market.map(item => [item.id, item])), [market])
  const [retrying, setRetrying] = useState(false)

  if (modulesError !== null) {
    const retry = async () => {
      setRetrying(true)
      try {
        await refresh()
      } finally {
        setRetrying(false)
      }
    }
    return (
      <Panel>
        <div role="alert">
          <EmptyState
            title="无法读取已安装的模块"
            description={modulesError}
            action={<Button disabled={retrying} onClick={() => void retry()}>{retrying ? '加载中…' : '重试'}</Button>}
          />
        </div>
      </Panel>
    )
  }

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
    if (isOwnActivationKey(event)) {
      event.preventDefault()
      onSelect(id)
    }
  }

  return (
    <div className="stack-16">
      <ModuleFilterBar
        filter={filter}
        searchLabel="搜索已安装模块"
        tabsLabel="按分类筛选已安装模块"
        placeholder="搜索已安装模块名称、说明或契约…"
      />

      {filter.filtered.length === 0 ? (
        <NoMatches title="没有匹配的已安装模块" onReset={filter.reset} />
      ) : (
        <div className="module-grid">
          {filter.filtered.map(mod => {
            const m = mod.manifest
            const updateOffer = findUpdateOffer(mod, marketById)
            const isIgnored = Boolean(updateById.get(m.id)?.ignored)
            const showUpdateBadge = Boolean(updateOffer && !isIgnored)
            const localBadge = localInstallBadge(mod)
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
                      {moduleIcon(m.category, m)}
                    </span>
                    <div className="module-title-wrap">
                      <span className="module-name">{m.name}</span>
                      {localBadge && (
                        <span className="module-local-mark" title={localBadge.title}>
                          {localBadge.label}
                        </span>
                      )}
                      {showUpdateBadge && updateOffer && (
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
                      const replaced = next ? findConflictingEnabledModules(modules, mod) : []
                      const msg = next
                        ? (replaced.length > 0 ? `已启用 ${m.name}（已自动停用 ${replaced.map(r => r.manifest.name).join('、')}）` : `已启用 ${m.name}`)
                        : `已停用 ${m.name}`
                      void run(msg, async () => {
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
      )}
    </div>
  )
})
