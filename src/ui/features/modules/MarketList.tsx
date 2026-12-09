/** Marketplace view: SearchField and grouped list of modules across all enabled sources. */
import { useMemo, useState } from 'react'
import type { MarketModule } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, EmptyState, GroupedList, Panel, Row, SearchField } from '../../components/index.ts'
import { moduleIcon } from './moduleHelpers.tsx'

export function MarketList({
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
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return market
    return market.filter(item => {
      const hay = `${item.name} ${item.id} ${item.description ?? ''} ${item.contracts.join(' ')}`.toLowerCase()
      return hay.includes(q)
    })
  }, [market, query])

  return (
    <div className="stack-16">
      <div className="mod-toolbar">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="搜索模块名称、说明或契约…"
          label="搜索模块市场"
        />
      </div>

      {loading && market.length === 0 ? (
        <Panel>
          <EmptyState description="正在加载模块市场…" />
        </Panel>
      ) : filtered.length === 0 ? (
        <Panel>
          <EmptyState
            title="没有匹配的模块"
            description={query.trim() ? '换个关键词试试，或清空搜索条件。' : '当前没有可用模块，可以前往「来源」检查并同步。'}
            action={query.trim()
              ? <Button onClick={() => setQuery('')}>清空搜索</Button>
              : <Button onClick={onOpenSources}>查看来源</Button>}
          />
        </Panel>
      ) : (
        <Panel>
          <GroupedList>
            {filtered.map(item => {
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
                  <span className="module-icon">{moduleIcon(item.category, item.id)}</span>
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
}
