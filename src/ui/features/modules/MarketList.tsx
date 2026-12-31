/** Marketplace view: search, category tabs and grouped list of modules across all enabled sources. */
import type { MarketModule } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, EmptyState, GroupedList, Panel, Row } from '../../components/index.ts'
import { moduleIcon } from './moduleHelpers.tsx'
import { marketDiscovery } from './moduleDiscovery.ts'
import { ModuleFilterBar, NoMatches, useModuleFilter } from './ModuleFilter.tsx'
import { overridable } from '../../frontend/overridable.tsx'

export const MarketList = overridable('MarketList', function MarketList({
  market,
  loading,
  onPickSource,
  onOpenSources,
  onReload,
}: {
  market: MarketModule[]
  loading: boolean
  onPickSource: (item: MarketModule) => void
  onOpenSources: () => void
  onReload: () => Promise<void>
}) {
  const { busy, run } = useShell()
  const filter = useModuleFilter(marketDiscovery, market)

  return (
    <div className="stack-16">
      <ModuleFilterBar
        filter={filter}
        searchLabel="搜索模块市场"
        tabsLabel="按分类筛选模块市场"
        placeholder="搜索模块名称、说明或契约…"
        showTabs={market.length > 0}
      />

      {loading && market.length === 0 ? (
        <Panel>
          <EmptyState description="正在加载模块市场…" />
        </Panel>
      ) : filter.filtered.length === 0 && filter.filtering ? (
        <NoMatches title="没有匹配的模块" onReset={filter.reset} />
      ) : filter.filtered.length === 0 ? (
        <Panel>
          <EmptyState
            title="模块市场为空"
            description="还没有从来源发现模块，可以前往「来源」检查并同步。"
            action={<Button onClick={onOpenSources}>查看来源</Button>}
          />
        </Panel>
      ) : (
        <Panel>
          <GroupedList>
            {filter.filtered.map(item => {
              const multiSource = item.sources.length > 1
              const primarySource = item.sources[0]!
              const boundSource = item.installed?.sourceId
                ? item.sources.find(s => s.sourceId === item.installed?.sourceId) ?? primarySource
                : primarySource
              const hasUpdate = Boolean(item.installed && boundSource.latestVersion !== item.installed.version)

              const handleAction = () => {
                if (multiSource) {
                  onPickSource(item)
                  return
                }
                const verb = hasUpdate ? '更新' : '安装'
                void run(`已${verb} ${item.name}`, async () => {
                  await api.installModule({
                    id: item.id,
                    sourceId: boundSource.sourceId,
                    version: boundSource.latestVersion,
                  })
                  await onReload()
                })
              }

              return (
                <Row key={item.id} className="mod-row" data-market-id={item.id}>
                  <span className="module-icon">{moduleIcon(item.category, item)}</span>
                  <div className="mod-row-main">
                    <div className="mod-row-title-line">
                      <span className="mod-row-name">{item.name}</span>
                      <span className="mod-row-ver mono">v{item.latestVersion}</span>
                    </div>
                    <div className="mod-row-desc">{item.description || '暂无说明。'}</div>
                  </div>
                  <div className="mod-row-actions">
                    {!item.installed ? (
                      <Button variant="primary" disabled={busy} onClick={handleAction}>
                        安装
                      </Button>
                    ) : hasUpdate ? (
                      <Button variant="primary" disabled={busy} onClick={handleAction}>
                        更新
                      </Button>
                    ) : (
                      <Button disabled>已安装</Button>
                    )}
                  </div>
                </Row>
              )
            })}
          </GroupedList>
        </Panel>
      )}
    </div>
  )
})
