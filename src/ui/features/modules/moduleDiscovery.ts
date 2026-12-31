import type { MarketModule, ModuleInfo } from '../../../shared/types.ts'

/** How one module list is searched and grouped; the installed list and the market share everything else. */
export interface ModuleDiscovery<T> {
  categoryOf: (item: T) => string
  /** The text a search looks in. */
  haystack: (item: T) => string
}

export const installedDiscovery: ModuleDiscovery<ModuleInfo> = {
  categoryOf: mod => mod.manifest.category || 'other',
  haystack: ({ manifest }) => `${manifest.name} ${manifest.id} ${manifest.description ?? ''} ${manifest.contracts.join(' ')} ${manifest.capabilities?.join(' ') ?? ''}`,
}

export const marketDiscovery: ModuleDiscovery<MarketModule> = {
  categoryOf: item => item.category || 'other',
  haystack: item => `${item.name} ${item.id} ${item.description ?? ''} ${item.author ?? ''} ${item.sourceName} ${item.contracts.join(' ')}`,
}

export interface CategoryCount {
  key: string
  count: number
}

function matcher<T>(discovery: ModuleDiscovery<T>, query: string): (item: T) => boolean {
  const q = query.trim().toLowerCase()
  return item => !q || discovery.haystack(item).toLowerCase().includes(q)
}

export function filterModules<T>(discovery: ModuleDiscovery<T>, items: T[], query: string, category: string): T[] {
  const matches = matcher(discovery, query)
  return items.filter(item => (category === 'all' || discovery.categoryOf(item) === category) && matches(item))
}

/**
 * The category tabs for a list: `all` first, then every category the list has, in the order the list first shows
 * them, each counting only the items that match the search. A category without matches keeps its tab with 0, so
 * the tabs stay put while typing and the selected one stays selectable. A selected category no item has any more
 * falls back to `all`.
 */
export function categoryTabs<T>(
  discovery: ModuleDiscovery<T>,
  items: T[],
  query: string,
  selected: string,
): { tabs: CategoryCount[], active: string } {
  const order = [...new Set(items.map(discovery.categoryOf))]
  const active = selected === 'all' || order.includes(selected) ? selected : 'all'
  const matches = matcher(discovery, query)
  const counts = new Map<string, number>()
  let total = 0
  for (const item of items) {
    if (!matches(item)) continue
    total += 1
    const key = discovery.categoryOf(item)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return {
    tabs: [{ key: 'all', count: total }, ...order.map(key => ({ key, count: counts.get(key) ?? 0 }))],
    active,
  }
}
