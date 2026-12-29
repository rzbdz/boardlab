/** History page: day-grouped usage timeline, search, filter menu, expandable steps and load more. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryResponse } from '../../../shared/types.ts'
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
import { buildHistoryEntries, groupHistoryByDay, type HistoryEntry } from './historyModel.ts'

const PAGE_STEP = 50

export function HistoryPage() {
  const { you, refreshKey } = useShell()
  const [limit, setLimit] = useState(PAGE_STEP)
  const [data, setData] = useState<HistoryResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [query, setQuery] = useState('')
  const [onlyFailed, setOnlyFailed] = useState(false)
  const [kindFilter, setKindFilter] = useState<HistoryEntry['kind'] | ''>('')
  const [boardFilter, setBoardFilter] = useState('')
  const [actorFilter, setActorFilter] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const loadMoreRef = useRef(false)

  const load = useCallback(async (nextLimit: number, more = false) => {
    if (more) setLoadingMore(true)
    setLoadError(null)
    try {
      const res = await api.history(nextLimit)
      setData(res)
    } catch (error) {
      setLoadError((error as Error).message)
    } finally {
      if (more) setLoadingMore(false)
    }
  }, [])

  useEffect(() => {
    const more = loadMoreRef.current
    loadMoreRef.current = false
    void load(limit, more)
  }, [limit, refreshKey, load])

  const entries = useMemo(() => (data ? buildHistoryEntries(data, you) : []), [data, you])

  const boardOptions = useMemo(() => {
    const names = new Set<string>()
    for (const entry of entries) {
      if (entry.board) names.add(entry.board)
    }
    return [...names].sort()
  }, [entries])

  const actorOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of entries) {
      if (!map.has(entry.actorKey)) map.set(entry.actorKey, entry.actorLabel)
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
  }, [entries])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(entry => {
      if (onlyFailed && !entry.hasFailure) return false
      if (kindFilter && entry.kind !== kindFilter) return false
      if (boardFilter && entry.board !== boardFilter) return false
      if (actorFilter && entry.actorKey !== actorFilter) return false
      if (q && !entry.searchText.includes(q)) return false
      return true
    })
  }, [entries, onlyFailed, kindFilter, boardFilter, actorFilter, query])

  const dayGroups = useMemo(() => groupHistoryByDay(filtered), [filtered])

  const activeFilters: string[] = []
  if (kindFilter) activeFilters.push(({ lease: '用板记录', scan: '扫描记录', action: '独立操作' } as const)[kindFilter])
  if (onlyFailed) activeFilters.push('只看失败')
  if (boardFilter) activeFilters.push(boardFilter)
  if (actorFilter) {
    const label = actorOptions.find(([key]) => key === actorFilter)?.[1] ?? actorFilter
    activeFilters.push(label)
  }

  const filterLabel = activeFilters.length === 0
    ? '筛选'
    : activeFilters.length === 1
      ? activeFilters[0]!
      : `筛选（${activeFilters.length}）`

  const filterItems: MenuItem[] = [
    { kind: 'section', label: '记录类型' },
    { label: '全部类型', checked: !kindFilter, onSelect: () => setKindFilter('') },
    { label: '用板记录', checked: kindFilter === 'lease', onSelect: () => setKindFilter(kindFilter === 'lease' ? '' : 'lease') },
    { label: '扫描记录', checked: kindFilter === 'scan', onSelect: () => setKindFilter(kindFilter === 'scan' ? '' : 'scan') },
    { label: '独立操作', checked: kindFilter === 'action', onSelect: () => setKindFilter(kindFilter === 'action' ? '' : 'action') },
    { kind: 'separator' },
    { kind: 'section', label: '状态' },
    {
      label: '只看失败',
      checked: onlyFailed,
      onSelect: () => setOnlyFailed(v => !v),
    },
    { kind: 'separator' },
    { kind: 'section', label: '按板子' },
    {
      label: '全部板子',
      checked: !boardFilter,
      onSelect: () => setBoardFilter(''),
    },
    ...boardOptions.map(name => ({
      label: name,
      checked: boardFilter === name,
      onSelect: () => setBoardFilter(boardFilter === name ? '' : name),
    })),
    { kind: 'separator' },
    { kind: 'section', label: '按人' },
    {
      label: '全部',
      checked: !actorFilter,
      onSelect: () => setActorFilter(''),
    },
    ...actorOptions.map(([key, label]) => ({
      label,
      checked: actorFilter === key,
      onSelect: () => setActorFilter(actorFilter === key ? '' : key),
    })),
    ...(activeFilters.length > 0 ? [
      { kind: 'separator' as const },
      {
        label: '清除筛选',
        onSelect: () => {
          setOnlyFailed(false)
          setKindFilter('')
          setBoardFilter('')
          setActorFilter('')
        },
      },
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

  const hasAnyFilter = !!(query.trim() || activeFilters.length > 0)
  const resetAll = () => {
    setQuery('')
    setOnlyFailed(false)
    setKindFilter('')
    setBoardFilter('')
    setActorFilter('')
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">历史</h1>
          <p className="page-sub">查看谁在什么时候使用过板子，以及执行了哪些操作。</p>
        </div>
      </div>

      <div className="hist-toolbar">
        <SearchField
          value={query}
          onChange={setQuery}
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
              <EmptyState title="无法加载历史记录" description={loadError} action={<Button onClick={() => void load(limit)}>重试</Button>} />
            </div>
          ) : <div role="status"><EmptyState description="正在加载历史记录…" /></div>}
        </Panel>
      ) : dayGroups.length === 0 ? (
        <Panel>
          <EmptyState
            description={hasAnyFilter ? '没有匹配的历史记录。' : '还没有历史记录。'}
            action={hasAnyFilter ? <Button onClick={resetAll}>清除筛选</Button> : undefined}
          />
        </Panel>
      ) : (
        <div className="stack-20">
          {loadError && (
            <div className="hist-recovery">
              <span role="alert">无法刷新历史记录，当前仍显示上次加载的记录。</span>
              <Button onClick={() => void load(limit)}>重试</Button>
            </div>
          )}
          {dayGroups.map(group => (
            <section key={group.key}>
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
                onClick={() => {
                  const next = limit + PAGE_STEP
                  loadMoreRef.current = true
                  setLimit(next)
                }}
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
