/** State and operations of the modules page, for ModulesPage and any frontend that lays the page out anew. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { MarketModule, MarketModuleSourceOffer, ModuleInfo, ModuleSource, ModuleUpdateItem } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import type { SegmentedOption } from '../../components/index.ts'
import { findUpdateOffer } from './moduleHelpers.tsx'

export type ModulesTab = 'installed' | 'market' | 'sources'

/** The tab a sub-route of `#modules` opens: `market`, `sources`, or 已安装 for anything else. */
export function parseModulesTab(subRoute: string): ModulesTab {
  if (subRoute === 'market' || subRoute === 'sources') return subRoute
  return 'installed'
}

/** The module whose sheet is open, with the update its source offers. */
export interface ModuleSheetTarget {
  module: ModuleInfo
  updateOffer: MarketModuleSourceOffer | null
  /** Whether the person ignored that update. */
  updateIgnored: boolean
}

export interface ModulesPageModel {
  /** The tab on screen, kept in the address. */
  tab: ModulesTab
  /** The three tabs with their labels and counts. */
  tabs: Array<SegmentedOption<ModulesTab>>
  setTab: (tab: ModulesTab) => void
  modules: ModuleInfo[]
  /** Why the installed modules could not be read; null once a list is known. */
  modulesError: string | null
  /** How many installed modules are enabled; null while the list cannot be read. */
  enabledCount: number | null
  market: MarketModule[]
  /** Whether the market is being read and not shown yet. */
  marketLoading: boolean
  sources: ModuleSource[]
  /** Every module update boardd knows of by module id, ignored ones included. */
  updateById: Map<string, ModuleUpdateItem>
  /** The updates not ignored, which 全部更新 installs. */
  pendingUpdates: ModuleUpdateItem[]
  busy: boolean
  /** The module whose sheet is open; null when none is. */
  sheet: ModuleSheetTarget | null
  openModule: (id: string) => void
  closeModule: () => void
  localInstallOpen: boolean
  openLocalInstall: () => void
  closeLocalInstall: () => void
  /** After a local install: closes the dialog, reads everything again and shows 已安装. */
  localInstalled: () => Promise<void>
  /** The source in the form dialog: `new` while adding one, null while the dialog is closed. */
  editingSource: ModuleSource | 'new' | null
  addSource: () => void
  editSource: (source: ModuleSource) => void
  closeSourceForm: () => void
  /** After the form saved a source: closes the dialog and reads everything again. */
  sourceSaved: () => Promise<void>
  /** The market module offered by several sources whose picker is open. */
  pickerModule: MarketModule | null
  pickSource: (module: MarketModule) => void
  closePicker: () => void
  /** Closes the picker and installs the module from the chosen source and version. */
  installFromPicker: (sourceId: string, version: string) => Promise<void>
  /** 同步: reads every source again. */
  syncAll: () => void
  /** 全部更新: installs every pending update. */
  updateAll: () => void
  /** 忽略本次所有更新. */
  ignoreAllUpdates: () => void
  /** Reads the installed modules, the market and the sources again. */
  reload: () => Promise<void>
}

export function useModulesPage(): ModulesPageModel {
  const { state, modules, modulesError, busy, refreshKey, subRoute, run, toast, navigate, refresh } = useShell()
  const tab = parseModulesTab(subRoute)

  const [sources, setSources] = useState<ModuleSource[]>([])
  const [market, setMarket] = useState<MarketModule[]>([])
  const [marketLoading, setMarketLoading] = useState(true)
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null)
  const [localInstallOpen, setLocalInstallOpen] = useState(false)
  const [editingSource, setEditingSource] = useState<ModuleSource | 'new' | null>(null)
  const [pickerModule, setPickerModule] = useState<MarketModule | null>(null)

  const setTab = (next: ModulesTab) => {
    navigate('modules', next === 'installed' ? '' : next)
  }

  const loadMarketAndSources = useCallback(async (refreshRemote = false, silent = false) => {
    if (!silent) setMarketLoading(true)
    try {
      const [marketRes, sourcesRes] = await Promise.all([
        api.moduleMarket(refreshRemote),
        api.moduleSources(),
      ])
      setMarket(marketRes.modules)
      setSources(sourcesRes.sources)
    } catch (error) {
      if (!silent) toast((error as Error).message, true)
    } finally {
      if (!silent) setMarketLoading(false)
    }
  }, [toast])

  useEffect(() => {
    void loadMarketAndSources(false)
  }, [loadMarketAndSources])

  useEffect(() => {
    if (refreshKey > 0) void loadMarketAndSources(false, true)
  }, [refreshKey, loadMarketAndSources])

  const reloadAll = useCallback(async (refreshRemote = false) => {
    await Promise.all([refresh(), loadMarketAndSources(refreshRemote)])
  }, [refresh, loadMarketAndSources])
  const reload = () => reloadAll(false)

  const marketById = useMemo(() => new Map(market.map(item => [item.id, item])), [market])
  const updateById = useMemo(
    () => new Map(state.updates.modules.map(item => [item.id, item])),
    [state.updates.modules],
  )
  const pendingUpdates = useMemo(
    () => state.updates.modules.filter(item => !item.ignored),
    [state.updates.modules],
  )
  const selectedModule = selectedModuleId
    ? modules.find(mod => mod.manifest.id === selectedModuleId) ?? null
    : null

  const tabs: Array<SegmentedOption<ModulesTab>> = [
    { key: 'installed', label: '已安装', count: modulesError === null ? modules.length : undefined },
    { key: 'market', label: '模块市场', count: market.length },
    { key: 'sources', label: '来源', count: sources.length },
  ]

  const syncAll = () => {
    void run('已同步全部来源', async () => {
      await api.syncModuleSources()
      await reloadAll(false)
    })
  }

  const updateAll = () => {
    void run(`已更新全部 ${pendingUpdates.length} 个模块`, async () => {
      const failed: string[] = []
      for (const item of pendingUpdates) {
        try {
          await api.installModule({
            id: item.id,
            sourceId: item.sourceId,
            version: item.latestVersion,
          })
        } catch (err) {
          failed.push(`${item.name}: ${(err as Error).message}`)
        }
      }
      await reloadAll(false)
      if (failed.length) {
        throw new Error(`部分模块更新失败：${failed.join('；')}`)
      }
    })
  }

  const ignoreAllUpdates = () => {
    void run('已忽略本次所有更新', async () => {
      await api.ignoreUpdates({ scope: 'all-modules' })
      await reloadAll(false)
    })
  }

  const installFromPicker = async (sourceId: string, version: string) => {
    const target = pickerModule
    if (!target) return
    setPickerModule(null)
    const verb = target.installed ? '更新' : '安装'
    await run(`已${verb} ${target.name}`, async () => {
      await api.installModule({ id: target.id, sourceId, version })
      await reloadAll(false)
    })
  }

  return {
    tab,
    tabs,
    setTab,
    modules,
    modulesError,
    enabledCount: modulesError === null ? modules.filter(mod => mod.enabled).length : null,
    market,
    marketLoading,
    sources,
    updateById,
    pendingUpdates,
    busy,
    sheet: selectedModule
      ? {
        module: selectedModule,
        updateOffer: findUpdateOffer(selectedModule, marketById),
        updateIgnored: Boolean(updateById.get(selectedModule.manifest.id)?.ignored),
      }
      : null,
    openModule: setSelectedModuleId,
    closeModule: () => setSelectedModuleId(null),
    localInstallOpen,
    openLocalInstall: () => setLocalInstallOpen(true),
    closeLocalInstall: () => setLocalInstallOpen(false),
    localInstalled: async () => {
      setLocalInstallOpen(false)
      await reloadAll(false)
      setTab('installed')
    },
    editingSource,
    addSource: () => setEditingSource('new'),
    editSource: setEditingSource,
    closeSourceForm: () => setEditingSource(null),
    sourceSaved: async () => {
      setEditingSource(null)
      await reloadAll(false)
    },
    pickerModule,
    pickSource: setPickerModule,
    closePicker: () => setPickerModule(null),
    installFromPicker,
    syncAll,
    updateAll,
    ignoreAllUpdates,
    reload,
  }
}
