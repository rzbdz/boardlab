/** Marketplace view: search, category tabs and one row per (source, module) offer across all enabled sources. */
import type { MarketModule } from '../../../shared/types.ts'
import { compareSemver } from '../../../shared/semver.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, EmptyState, GroupedList, Panel, Row } from '../../components/index.ts'
import { moduleIcon } from './moduleHelpers.tsx'
import { marketDiscovery } from './moduleDiscovery.ts'
import { ModuleFilterBar, NoMatches, useModuleFilter } from './ModuleFilter.tsx'

export function MarketList({
  market,
  loading,
  onOpenSources,
  onReload,
}: {
  market: MarketModule[]
  loading: boolean
  onOpenSources: () => void
  onReload: () => Promise<void>
}) {
  const { busy, run } = useShell()
  const filter = useModuleFilter(marketDiscovery, market)

  return (
    <div className="stack-16" data-modern-module-view="market">
      <ModuleFilterBar
        filter={filter}
        searchLabel="搜索模块市场"
        tabsLabel="按分类筛选模块市场"
        placeholder="搜索模块名称、说明、来源或契约…"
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
              const installedHere = Boolean(item.installed && item.installed.sourceId === item.sourceId)
              const hasUpdate = installedHere && item.installed !== null && compareSemver(item.latestVersion, item.installed.version) > 0
              const installedElsewhere = item.installed && !installedHere ? item.installed : null
              const verb = hasUpdate ? '更新' : '安装'

              const handleAction = () => {
                void run(`已${verb} ${item.name}`, async () => {
                  await api.installModule({
                    id: item.id,
                    sourceId: item.sourceId,
                    version: item.latestVersion,
                  })
                  await onReload()
                })
              }

              const description = [
                item.description || '暂无说明。',
                installedElsewhere
                  ? `已从 ${installedElsewhere.sourceName ?? '本地'} 安装 v${installedElsewhere.version}，安装这个来源会更换安装来源`
                  : '',
              ].filter(Boolean).join(' ')

              return (
                <Row
                  key={`${item.sourceId}:${item.id}`}
                  className="mod-row"
                  data-market-id={item.id}
                  data-market-source-id={item.sourceId}
                >
                  <span className="module-icon">{moduleIcon(item.category, item)}</span>
                  <div className="mod-row-main">
                    <div className="mod-row-title-line">
                      <span className="mod-row-name">{item.name}</span>
                      <span className="mod-row-ver mono">v{item.latestVersion}</span>
                      <span className="mod-row-source" title={`来源：${item.sourceName}`}>{item.sourceName}</span>
                    </div>
                    <div className="mod-row-desc">{description}</div>
                  </div>
                  <div className="mod-row-actions">
                    {!installedHere ? (
                      <Button variant="primary" disabled={busy} onClick={handleAction}>
                        {verb}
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
}
