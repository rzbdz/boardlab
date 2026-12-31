/** State and operations of the market list: the filter, what each row offers, and installing. */
import type { MarketModule, MarketModuleSourceOffer } from '../../../shared/types.ts'
import { compareSemver } from '../../../shared/semver.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { marketDiscovery } from './moduleDiscovery.ts'
import { newestOffer } from './moduleHelpers.tsx'
import { useModuleFilter, type ModuleFilter } from './ModuleFilter.tsx'

/** What a market row offers: 安装, 更新, or nothing for a module installed at the latest version. */
export type MarketRowAction = 'install' | 'update' | 'installed'

export interface MarketModuleView {
  item: MarketModule
  /** The source a single install or update uses: the installed module's own source, else the newest offer. */
  offer: MarketModuleSourceOffer
  action: MarketRowAction
}

/** The row's view of `item`. */
export function marketModuleView(item: MarketModule): MarketModuleView {
  const installedSource = item.installed?.sourceId
    ? item.sources.find(s => s.sourceId === item.installed?.sourceId)
    : undefined
  const offer = installedSource ?? newestOffer(item.sources)
  const action: MarketRowAction = !item.installed
    ? 'install'
    : compareSemver(offer.latestVersion, item.installed.version) > 0 ? 'update' : 'installed'
  return { item, offer, action }
}

export interface MarketListModel {
  /** Search and category over the market. */
  filter: ModuleFilter<MarketModule>
  /** The modules the filter lets through, ready for their rows. */
  rows: MarketModuleView[]
  busy: boolean
  /**
   * 安装 or 更新 a row: a module offered by several sources opens the source picker, any other is installed from its
   * offer at the latest version.
   */
  install: (row: MarketModuleView) => void
}

export function useMarketList(options: {
  market: MarketModule[]
  onPickSource: (item: MarketModule) => void
  onReload: () => Promise<void>
}): MarketListModel {
  const { market, onPickSource, onReload } = options
  const { busy, run } = useShell()
  const filter = useModuleFilter(marketDiscovery, market)

  const install = ({ item, offer, action }: MarketModuleView) => {
    if (item.sources.length > 1) {
      onPickSource(item)
      return
    }
    const verb = action === 'update' ? '更新' : '安装'
    void run(`已${verb} ${item.name}`, async () => {
      await api.installModule({
        id: item.id,
        sourceId: offer.sourceId,
        version: offer.latestVersion,
      })
      await onReload()
    })
  }

  return { filter, rows: filter.filtered.map(marketModuleView), busy, install }
}
