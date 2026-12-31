/** The history page's state and operations, for `HistoryPage` and for an override that lays the page out anew. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import type { MenuItem } from '../../components/index.ts'
import { emptyHistoryFilters, filterHistory, type HistoryFilters } from './historyFilters.ts'
import {
  buildHistoryFilterMenu,
  historyActorOptions,
  historyBoardOptions,
  historyFilterButtonLabel,
  historyFilterLabels,
} from './historyFilterMenu.ts'
import { buildHistoryEntries, groupHistoryByDay, type HistoryDayGroup, type HistoryEntry } from './historyModel.ts'
import { HistoryLoader, initialHistoryLoadState } from './historyRecovery.ts'

const PAGE_STEP = 50

export interface HistoryPageView {
  /** Whether a history answer has arrived; until then the page shows loading or `loadError`. */
  loaded: boolean
  /** Why the last request failed; once `loaded`, the page still shows the records from before. */
  loadError: string | null
  retrying: boolean
  retry: () => void
  /** Search and filters as chosen; `query` is the search field. */
  filters: HistoryFilters
  setQuery: (query: string) => void
  setFilters: (patch: Partial<HistoryFilters>) => void
  /** Clears the search and every filter. */
  resetFilters: () => void
  /** The items of the 筛选 menu, ready for `Menu`. */
  filterMenu: MenuItem[]
  /** The text of the 筛选 button. */
  filterLabel: string
  /** The chosen filters in words, search excluded; empty when none is chosen. */
  activeFilters: string[]
  /** Whether a search or a filter is in effect. */
  filtering: boolean
  /** Every board and every person (`[actorKey, label]`) in the loaded records, for filters of one's own. */
  boardOptions: string[]
  actorOptions: Array<[string, string]>
  /** All loaded entries, newest first, before search and filters. */
  entries: HistoryEntry[]
  /** The entries that match, by day, newest first. */
  groups: HistoryDayGroup[]
  isExpanded: (entryId: string) => boolean
  toggleEntry: (entryId: string) => void
  /** Whether older records can be loaded with `loadMore`. */
  hasMore: boolean
  loadingMore: boolean
  loadMore: () => void
}

export function useHistoryPage(): HistoryPageView {
  const { you, refreshKey } = useShell()
  const [{ data, error: loadError, loadingMore, retrying }, setLoadState] = useState(() => initialHistoryLoadState(PAGE_STEP))
  const [filters, setFilterState] = useState<HistoryFilters>(emptyHistoryFilters)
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

  const entries = useMemo(() => (data ? buildHistoryEntries(data, you) : []), [data, you])
  const boardOptions = useMemo(() => historyBoardOptions(entries), [entries])
  const actorOptions = useMemo(() => historyActorOptions(entries), [entries])
  const groups = useMemo(() => groupHistoryByDay(filterHistory(entries, filters)), [entries, filters])

  const setFilters = useCallback((patch: Partial<HistoryFilters>) => setFilterState(prev => ({ ...prev, ...patch })), [])
  const setQuery = useCallback((query: string) => setFilters({ query }), [setFilters])
  const resetFilters = useCallback(() => setFilterState(emptyHistoryFilters), [])

  const activeFilters = historyFilterLabels(filters, actorOptions)

  return {
    loaded: !!data,
    loadError,
    retrying,
    retry: () => loaderRef.current?.retry(),
    filters,
    setQuery,
    setFilters,
    resetFilters,
    filterMenu: buildHistoryFilterMenu(filters, boardOptions, actorOptions, setFilters),
    filterLabel: historyFilterButtonLabel(activeFilters),
    activeFilters,
    filtering: !!(filters.query.trim() || activeFilters.length > 0),
    boardOptions,
    actorOptions,
    entries,
    groups,
    isExpanded: entryId => expanded.has(entryId),
    toggleEntry: entryId => setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(entryId)) next.delete(entryId)
      else next.add(entryId)
      return next
    }),
    hasMore: !!data?.hasMore,
    loadingMore,
    loadMore: () => loaderRef.current?.loadMore(),
  }
}
