/** The history page's toolbar: search, the 筛选 menu and the line naming the filters in effect. */
import { Button, IconChevronDown, Menu, SearchField, type MenuItem } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface HistoryFilterMenuProps {
  /** The menu's items (`useHistoryPage().filterMenu`). */
  items: MenuItem[]
  /** The button's text: 筛选, the one chosen filter, or 筛选（n）. */
  label: string
  /** Whether a filter is chosen. */
  active: boolean
}

export interface HistoryToolbarProps {
  query: string
  onQueryChange: (query: string) => void
  /** The 筛选 menu's items and button text, passed on to `HistoryFilterMenu`. */
  filterItems: MenuItem[]
  filterLabel: string
  /** Whether a filter is chosen (the search does not count). */
  filterActive: boolean
}

export interface HistoryActiveFiltersProps {
  /** The chosen filters in words. */
  labels: string[]
  /** Clears the search and every filter. */
  onReset: () => void
}

export const HistoryFilterMenu = overridable('HistoryFilterMenu', function HistoryFilterMenu({ items, label, active }: HistoryFilterMenuProps) {
  return (
    <Menu
      items={items}
      trigger={({ toggle, ref }) => (
        <Button
          ref={ref}
          variant={active ? 'primary' : 'secondary'}
          className="hist-filter-btn"
          onClick={toggle}
        >
          <span>{label}</span>
          <IconChevronDown size={14} />
        </Button>
      )}
    />
  )
})

export const HistoryToolbar = overridable('HistoryToolbar', function HistoryToolbar({
  query,
  onQueryChange,
  filterItems,
  filterLabel,
  filterActive,
}: HistoryToolbarProps) {
  return (
    <div className="hist-toolbar">
      <SearchField
        value={query}
        onChange={onQueryChange}
        placeholder="搜索板子、人、用途或步骤"
        label="搜索历史记录"
      />
      <HistoryFilterMenu items={filterItems} label={filterLabel} active={filterActive} />
    </div>
  )
})

export const HistoryActiveFilters = overridable('HistoryActiveFilters', function HistoryActiveFilters({ labels, onReset }: HistoryActiveFiltersProps) {
  return (
    <div className="hist-filter-summary">
      <span>已筛选：{labels.join('、')}</span>
      <Button variant="plain" onClick={onReset}>重置搜索和筛选</Button>
    </div>
  )
})
