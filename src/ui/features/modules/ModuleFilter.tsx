/** Search, category tabs and the filter reset shared by the installed list and the market. */
import { useMemo, useState } from 'react'
import { Button, EmptyState, Panel, SearchField } from '../../components/index.ts'
import { moduleCategoryLabel } from './moduleHelpers.tsx'
import { categoryTabs, filterModules, type CategoryCount, type ModuleDiscovery } from './moduleDiscovery.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface ModuleFilter<T> {
  query: string
  setQuery: (query: string) => void
  tabs: CategoryCount[]
  active: string
  setCategory: (category: string) => void
  filtered: T[]
  filtering: boolean
  reset: () => void
}

export function useModuleFilter<T>(discovery: ModuleDiscovery<T>, items: T[]): ModuleFilter<T> {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const { tabs, active } = useMemo(() => categoryTabs(discovery, items, query, category), [discovery, items, query, category])
  const filtered = useMemo(() => filterModules(discovery, items, query, active), [discovery, items, query, active])
  return {
    query,
    setQuery,
    tabs,
    active,
    setCategory,
    filtered,
    filtering: Boolean(query.trim()) || active !== 'all',
    reset: () => { setQuery(''); setCategory('all') },
  }
}

export const ModuleFilterBar = overridable('ModuleFilterBar', function ModuleFilterBar<T>({ filter, searchLabel, tabsLabel, placeholder, showTabs = true }: {
  filter: ModuleFilter<T>
  searchLabel: string
  tabsLabel: string
  placeholder: string
  showTabs?: boolean
}) {
  return (
    <>
      <div className="mod-toolbar">
        <SearchField value={filter.query} onChange={filter.setQuery} placeholder={placeholder} label={searchLabel} />
      </div>
      {showTabs && (
        <div className="mod-cat-tabs" role="tablist" aria-label={tabsLabel}>
          {filter.tabs.map(tab => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter.active === tab.key}
              className={`mod-cat-tab ${filter.active === tab.key ? 'active' : ''}`.trim()}
              onClick={() => filter.setCategory(tab.key)}
            >
              <span>{moduleCategoryLabel(tab.key)}</span>
              <span className="mod-cat-count">{tab.count}</span>
            </button>
          ))}
        </div>
      )}
    </>
  )
})

export const NoMatches = overridable('NoMatches', function NoMatches({ title, onReset }: { title: string, onReset: () => void }) {
  return (
    <Panel>
      <EmptyState
        title={title}
        description="换个分类或关键词试试，或清空筛选条件。"
        action={<Button onClick={onReset}>清空筛选</Button>}
      />
    </Panel>
  )
})
