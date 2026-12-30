/** History page: day-grouped usage timeline, search, filter menu, expandable steps and load more. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import {
  Button,
  EmptyState,
  IconChevronDown,
  Menu,
  Panel,
  SearchField,
  type MenuItem,
} from '../../components/index.ts'
import { HistoryEntryRow } from './HistoryEntryRow.tsx'
import { emptyHistoryFilters, filterHistory, historyBoards, type HistoryFilters } from './historyFilters.ts'
import { buildHistoryEntries, groupHistoryByDay, type HistoryEntry } from './historyModel.ts'
import { HistoryLoader, initialHistoryLoadState } from './historyRecovery.ts'

const PAGE_STEP = 50

const KIND_LABELS: Array<[HistoryEntry['kind'], string]> = [['lease', '使用板子'], ['action', '其他操作'], ['scan', '扫描']]

export function HistoryPage() {
  const { you, refreshKey, navigate } = useShell()
  const [{ data, error: loadError, loadingMore, retrying }, setLoadState] = useState(() => initialHistoryLoadState(PAGE_STEP))
  const [filters, setFilters] = useState<HistoryFilters>(emptyHistoryFilters)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const loaderRef = useRef<HistoryLoader | null>(null)

  useEffect(() => {
    const loader = new HistoryLoader(limit => api.history(limit), setLoadState, PAGE_STEP)
    loaderRef.current = loader
    return () => {
      loader.dispose()
      loaderRef.current = null
    }
  }, [])

  useEffect(() => {
    loaderRef.current?.reload()
  }, [refreshKey])

  const retryButton = (
    <Button disabled={retrying} onClick={() => loaderRef.current?.retry()}>
      {retrying ? '加载中…' : '重试'}
    </Button>
  )

  const entries = useMemo(() => (data ? buildHistoryEntries(data, you) : []), [data, you])

  const setFilter = <Key extends keyof HistoryFilters>(key: Key, value: HistoryFilters[Key]) => {
    setFilters(previous => ({ ...previous, [key]: value }))
  }

  const boardOptions = useMemo(() => [...new Set(entries.flatMap(historyBoards))].sort(), [entries])
  const actorOptions = useMemo(() => {
    const labels = new Map(entries.map(entry => [entry.actorKey, entry.actorLabel]))
    if (you) labels.set(you, '我的记录')
    return [...labels.entries()].sort((left, right) => left[1].localeCompare(right[1], 'zh-CN'))
  }, [entries, you])

  const filtered = useMemo(() => filterHistory(entries, filters), [entries, filters])
  const dayGroups = useMemo(() => groupHistoryByDay(filtered), [filtered])

  const activeFilters = [
    filters.kind && KIND_LABELS.find(([kind]) => kind === filters.kind)![1],
    filters.failed && '只看失败',
    filters.board,
    filters.actor && (actorOptions.find(([key]) => key === filters.actor)?.[1] ?? filters.actor),
  ].filter(Boolean)

  const filterLabel = activeFilters.length === 0
    ? '筛选'
    : activeFilters.length === 1
      ? activeFilters[0]!
      : `筛选（${activeFilters.length}）`

  const filterItems: MenuItem[] = [
    { kind: 'section', label: '按类型' },
    { label: '全部类型', checked: !filters.kind, onSelect: () => setFilter('kind', '') },
    ...KIND_LABELS.map(([kind, label]) => ({ label, checked: filters.kind === kind, onSelect: () => setFilter('kind', kind) })),
    { kind: 'separator' },
    { kind: 'section', label: '状态' },
    { label: '只看失败', checked: filters.failed, onSelect: () => setFilter('failed', !filters.failed) },
    { kind: 'separator' },
    { kind: 'section', label: '按板子' },
    { label: '全部板子', checked: !filters.board, onSelect: () => setFilter('board', '') },
    ...boardOptions.map(name => ({
      label: name,
      checked: filters.board === name,
      onSelect: () => setFilter('board', filters.board === name ? '' : name),
    })),
    { kind: 'separator' },
    { kind: 'section', label: '按人' },
    { label: '全部', checked: !filters.actor, onSelect: () => setFilter('actor', '') },
    ...actorOptions.map(([key, label]) => ({
      label,
      checked: filters.actor === key,
      onSelect: () => setFilter('actor', filters.actor === key ? '' : key),
    })),
    ...(activeFilters.length > 0 ? [
      { kind: 'separator' as const },
      { label: '清除筛选', onSelect: () => setFilters(previous => ({ ...emptyHistoryFilters, query: previous.query })) },
    ] : []),
  ]

  const toggleExpand = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const hasAnyFilter = Boolean(filters.query.trim() || activeFilters.length)
  const resetAll = () => setFilters(emptyHistoryFilters)

  return (
    <div className="history-page" data-modern-region="history">
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">历史</h1>
          <p className="page-sub">查看谁在什么时候使用过板子，以及执行了哪些操作。</p>
        </div>
      </div>

      <div className="hist-toolbar">
        <SearchField
          value={filters.query}
          onChange={query => setFilter('query', query)}
          placeholder="搜索板子、人、用途或步骤"
          label="搜索历史记录"
        />
        <Menu
          items={filterItems}
          trigger={({ toggle, ref }) => (
            <Button
              ref={ref}
              variant={activeFilters.length > 0 ? 'primary' : 'secondary'}
              className="hist-filter-btn"
              onClick={toggle}
            >
              <span>{filterLabel}</span>
              <IconChevronDown size={14} />
            </Button>
          )}
        />
      </div>
      {activeFilters.length > 0 && (
        <div className="hist-filter-summary">
          <span>已筛选：{activeFilters.join('、')}</span>
          <Button variant="plain" onClick={resetAll}>重置搜索和筛选</Button>
        </div>
      )}

      {!data ? (
        <Panel>
          {loadError ? (
            <div role="alert">
              <EmptyState title="无法加载历史记录" description={loadError} action={retryButton} />
            </div>
          ) : <div role="status"><EmptyState description="正在加载历史记录…" /></div>}
        </Panel>
      ) : dayGroups.length === 0 ? (
        <Panel>
          <EmptyState
            description={hasAnyFilter ? '没有匹配的历史记录。' : '还没有历史记录。'}
            action={hasAnyFilter
              ? <Button onClick={resetAll}>清除筛选</Button>
              : <Button onClick={() => navigate('boards')}>查看板子</Button>}
          />
        </Panel>
      ) : (
        <div className="stack-20">
          {loadError && (
            <div className="hist-recovery">
              <span role="alert">无法刷新历史记录，当前仍显示上次加载的记录。</span>
              {retryButton}
            </div>
          )}
          {dayGroups.map(group => (
            <section key={group.key} className="history-day-group" data-history-day={group.key}>
              <div className="section-label">{group.label}</div>
              <Panel>
                {group.entries.map(entry => (
                  <HistoryEntryRow
                    key={entry.id}
                    entry={entry}
                    expanded={expanded.has(entry.id)}
                    onToggle={() => toggleExpand(entry.id)}
                  />
                ))}
              </Panel>
            </section>
          ))}

          {data.hasMore && (
            <div className="hist-more">
              <Button
                disabled={loadingMore}
                onClick={() => loaderRef.current?.loadMore()}
              >
                {loadingMore ? '加载中…' : '加载更多'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
