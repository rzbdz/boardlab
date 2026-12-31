/** History page: day-grouped usage timeline, search, filter menu, expandable steps and load more. */
import { overridable } from '../../frontend/overridable.tsx'
import { HistoryDay } from './HistoryDay.tsx'
import { HistoryEmpty, HistoryLoadMore, HistoryRecoveryNotice, HistoryStatus } from './HistoryStates.tsx'
import { HistoryActiveFilters, HistoryToolbar } from './HistoryToolbar.tsx'
import { useHistoryPage } from './useHistoryPage.ts'

/** The page's title and what it is for; it takes no props. */
export interface HistoryHeaderProps {}

export const HistoryHeader = overridable('HistoryHeader', function HistoryHeader(_props: HistoryHeaderProps) {
  return (
    <div className="page-header">
      <div className="page-title-group">
        <h1 className="page-title">历史</h1>
        <p className="page-sub">查看谁在什么时候使用过板子，以及执行了哪些操作。</p>
      </div>
    </div>
  )
})

export const HistoryPage = overridable('HistoryPage', function HistoryPage() {
  const page = useHistoryPage()

  return (
    <div>
      <HistoryHeader />

      <HistoryToolbar
        query={page.filters.query}
        onQueryChange={page.setQuery}
        filterItems={page.filterMenu}
        filterLabel={page.filterLabel}
        filterActive={page.activeFilters.length > 0}
      />
      {page.activeFilters.length > 0 && <HistoryActiveFilters labels={page.activeFilters} onReset={page.resetFilters} />}

      {!page.loaded ? (
        <HistoryStatus error={page.loadError} retrying={page.retrying} onRetry={page.retry} />
      ) : page.groups.length === 0 ? (
        <HistoryEmpty filtering={page.filtering} onReset={page.resetFilters} />
      ) : (
        <div className="stack-20">
          {page.loadError && <HistoryRecoveryNotice retrying={page.retrying} onRetry={page.retry} />}
          {page.groups.map(group => (
            <HistoryDay key={group.key} group={group} isExpanded={page.isExpanded} onToggle={page.toggleEntry} />
          ))}
          {page.hasMore && <HistoryLoadMore loading={page.loadingMore} onLoadMore={page.loadMore} />}
        </div>
      )}
    </div>
  )
})
