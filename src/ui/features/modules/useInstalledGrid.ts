/** State and operations of the installed modules grid: the filter, retrying a failed read, and enabling a module. */
import { useMemo, useState } from 'react'
import type { MarketModule, MarketModuleSourceOffer, ModuleInfo, ModuleUpdateItem } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { installedDiscovery } from './moduleDiscovery.ts'
import { useModuleFilter, type ModuleFilter } from './ModuleFilter.tsx'
import { findConflictingEnabledModules, findUpdateOffer, localInstallBadge } from './moduleHelpers.tsx'

/** What a card shows of one installed module besides the module itself. */
export interface InstalledModuleView {
  module: ModuleInfo
  /** The update its source offers and the person has not ignored, shown as 可更新; null without one. */
  update: MarketModuleSourceOffer | null
  /** 本地链接, 本地复制 or 本地目录 with a tooltip, for a module not installed from a source. */
  localBadge: { label: string, title: string } | null
}

/** One card's view of `mod`. */
export function installedModuleView(
  mod: ModuleInfo,
  marketById: Map<string, MarketModule>,
  updateById: Map<string, ModuleUpdateItem>,
): InstalledModuleView {
  const offer = findUpdateOffer(mod, marketById)
  const ignored = Boolean(updateById.get(mod.manifest.id)?.ignored)
  return { module: mod, update: offer && !ignored ? offer : null, localBadge: localInstallBadge(mod) }
}

/** The toast after enabling or disabling `mod`, naming the modules an enable turns off. */
export function moduleToggleLabel(modules: ModuleInfo[], mod: ModuleInfo, enabled: boolean): string {
  const name = mod.manifest.name
  if (!enabled) return `已停用 ${name}`
  const replaced = findConflictingEnabledModules(modules, mod)
  return replaced.length > 0 ? `已启用 ${name}（已自动停用 ${replaced.map(r => r.manifest.name).join('、')}）` : `已启用 ${name}`
}

export interface InstalledGridModel {
  /** Search and category over the installed modules. */
  filter: ModuleFilter<ModuleInfo>
  /** The modules the filter lets through, ready for their cards. */
  cards: InstalledModuleView[]
  busy: boolean
  /** Why the installed modules could not be read; null once a list is known. */
  modulesError: string | null
  retrying: boolean
  /** Reads the module list again after a failed read. */
  retry: () => Promise<void>
  /** Enables or disables a module, then calls `onReload`. */
  toggle: (mod: ModuleInfo, enabled: boolean) => void
}

export function useInstalledGrid(options: {
  modules: ModuleInfo[]
  market: MarketModule[]
  updateById: Map<string, ModuleUpdateItem>
  onReload: () => Promise<void>
}): InstalledGridModel {
  const { modules, market, updateById, onReload } = options
  const { busy, run, modulesError, refresh } = useShell()
  const filter = useModuleFilter(installedDiscovery, modules)
  const marketById = useMemo(() => new Map(market.map(item => [item.id, item])), [market])
  const [retrying, setRetrying] = useState(false)

  const retry = async () => {
    setRetrying(true)
    try {
      await refresh()
    } finally {
      setRetrying(false)
    }
  }

  return {
    filter,
    cards: filter.filtered.map(mod => installedModuleView(mod, marketById, updateById)),
    busy,
    modulesError,
    retrying,
    retry,
    toggle: (mod, enabled) => {
      void run(moduleToggleLabel(modules, mod, enabled), async () => {
        await api.toggleModule(mod.manifest.id, enabled)
        await onReload()
      })
    },
  }
}
