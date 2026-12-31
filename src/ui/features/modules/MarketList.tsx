/** Marketplace view: search, category tabs and the modules of every enabled source as rows; its loading and empty states. */
import type { MarketModule } from '../../../shared/types.ts'
import { Button, EmptyState, GroupedList, Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { MarketRow } from './MarketRow.tsx'
import { ModuleFilterBar, NoMatches } from './ModuleFilter.tsx'
import { useMarketList } from './useMarketList.ts'

export const MarketLoading = overridable('MarketLoading', function MarketLoading() {
  return (
    <Panel>
      <EmptyState description="正在加载模块市场…" />
    </Panel>
  )
})

export interface MarketEmptyProps {
  /** Opens the 来源 tab. */
  onOpenSources: () => void
}

export const MarketEmpty = overridable('MarketEmpty', function MarketEmpty({ onOpenSources }: MarketEmptyProps) {
  return (
    <Panel>
      <EmptyState
        title="模块市场为空"
        description="还没有从来源发现模块，可以前往「来源」检查并同步。"
        action={<Button onClick={onOpenSources}>查看来源</Button>}
      />
    </Panel>
  )
})

export interface MarketListProps {
  market: MarketModule[]
  /** Whether the market is being read and not shown yet. */
  loading: boolean
  /** Opens the source picker for a module several sources offer. */
  onPickSource: (item: MarketModule) => void
  onOpenSources: () => void
  /** Reads the modules again after an install. */
  onReload: () => Promise<void>
}

export const MarketList = overridable('MarketList', function MarketList({
  market,
  loading,
  onPickSource,
  onOpenSources,
  onReload,
}: MarketListProps) {
  const list = useMarketList({ market, onPickSource, onReload })
  const { filter } = list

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
        <MarketLoading />
      ) : list.rows.length === 0 && filter.filtering ? (
        <NoMatches title="没有匹配的模块" onReset={filter.reset} />
      ) : list.rows.length === 0 ? (
        <MarketEmpty onOpenSources={onOpenSources} />
      ) : (
        <Panel>
          <GroupedList>
            {list.rows.map(row => (
              <MarketRow
                key={row.item.id}
                item={row.item}
                offer={row.offer}
                action={row.action}
                busy={list.busy}
                onInstall={() => list.install(row)}
              />
            ))}
          </GroupedList>
        </Panel>
      )}
    </div>
  )
})
