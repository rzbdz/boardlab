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

export interface ModuleCategoryTabsProps {
  /** The categories with how many items match the search in each, 全部 first. */
  tabs: CategoryCount[]
  /** The selected category key; `all` for 全部. */
  active: string
  /** The accessible name of the tab list. */
  label: string
  onSelect: (category: string) => void
}

export const ModuleCategoryTabs = overridable('ModuleCategoryTabs', function ModuleCategoryTabs({ tabs, active, label, onSelect }: ModuleCategoryTabsProps) {
  return (
    <div className="mod-cat-tabs" role="tablist" aria-label={label}>
      {tabs.map(tab => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={active === tab.key}
          className={`mod-cat-tab ${active === tab.key ? 'active' : ''}`.trim()}
          onClick={() => onSelect(tab.key)}
        >
          <span>{moduleCategoryLabel(tab.key)}</span>
          <span className="mod-cat-count">{tab.count}</span>
        </button>
      ))}
    </div>
  )
})

export interface ModuleFilterBarProps<T> {
  filter: ModuleFilter<T>
  /** The accessible name of the search field. */
  searchLabel: string
  /** The accessible name of the category tabs. */
  tabsLabel: string
  placeholder: string
  /** Whether to show the category tabs; true unless there is nothing to sort. */
  showTabs?: boolean
}

export const ModuleFilterBar = overridable('ModuleFilterBar', function ModuleFilterBar<T>({ filter, searchLabel, tabsLabel, placeholder, showTabs = true }: ModuleFilterBarProps<T>) {
  return (
    <>
      <div className="mod-toolbar">
        <SearchField value={filter.query} onChange={filter.setQuery} placeholder={placeholder} label={searchLabel} />
      </div>
      {showTabs && (
        <ModuleCategoryTabs tabs={filter.tabs} active={filter.active} label={tabsLabel} onSelect={filter.setCategory} />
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
