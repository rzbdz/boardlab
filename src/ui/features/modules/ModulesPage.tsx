/** Temporary Modules page (wrapped from previous UI until redesigned). */
import { useCallback, useEffect, useState } from 'react'
import type { MarketModule, ModuleInfo, ModuleSource } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { IconFolder, IconGlobe, IconRefresh, IconStore } from '../../components/index.ts'
import { InstalledView } from './InstalledView.tsx'
import { MarketView, SourcesView } from './MarketAndSourcesView.tsx'
import { ModuleDetailView } from './ModuleDetailView.tsx'
import { LocalInstallModal, SourceFormModal, SourcePickerModal } from './ModuleModals.tsx'

export function ModulesPage() {
  const { run, toast } = useShell()
  const [view, setView] = useState<'installed' | 'market' | 'sources'>('installed')
  const [modules, setModules] = useState<ModuleInfo[]>([])
  const [sources, setSources] = useState<ModuleSource[]>([])
  const [market, setMarket] = useState<MarketModule[]>([])
  const [loading, setLoading] = useState(true)
  const [marketLoading, setMarketLoading] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showLocalModal, setShowLocalModal] = useState(false)
  const [editingSource, setEditingSource] = useState<ModuleSource | 'new' | null>(null)
  const [installPicker, setInstallPicker] = useState<MarketModule | null>(null)

  const loadInstalled = useCallback(async () => {
    try {
      const [modRes, srcRes] = await Promise.all([api.modules(), api.moduleSources().catch(() => ({ sources: [] }))])
      setModules(modRes.modules)
      setSources(srcRes.sources)
    } catch (e) {
      toast((e as Error).message, true)
    } finally {
      setLoading(false)
    }
  }, [toast])

  const loadMarket = useCallback(async (refresh = false) => {
    setMarketLoading(true)
    try {
      const [marketRes, srcRes] = await Promise.all([api.moduleMarket(refresh), api.moduleSources()])
      setMarket(marketRes.modules)
      setSources(srcRes.sources)
    } catch (e) {
      toast((e as Error).message, true)
    } finally {
      setMarketLoading(false)
    }
  }, [toast])

  useEffect(() => {
    void loadInstalled()
    void loadMarket(false)
  }, [loadInstalled, loadMarket])

  const reloadAll = useCallback(async (refreshRemote = false) => {
    await Promise.all([loadInstalled(), loadMarket(refreshRemote)])
  }, [loadInstalled, loadMarket])

  const selected = modules.find(m => m.manifest.id === selectedId)
  const sourceErrorCount = sources.filter(s => s.enabled && s.lastError).length

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">模块</h1>
        </div>
      </div>

      <div className="legacy-scope">
        {selected ? (
          <ModuleDetailView
            module={selected}
            onBack={() => { setSelectedId(null); void reloadAll(false) }}
            onRefresh={() => reloadAll(false)}
          />
        ) : (
          <div className="mod-shell">
            <div className="mod-bar">
              <nav className="mod-tabs" role="tablist" aria-label="模块管理视图">
                <button type="button" role="tab" aria-selected={view === 'installed'} className={`mod-tab ${view === 'installed' ? 'active' : ''}`} onClick={() => setView('installed')}>
                  已安装 <span className="mod-tab-count">{modules.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={view === 'market'} className={`mod-tab ${view === 'market' ? 'active' : ''}`} onClick={() => setView('market')}>
                  <IconStore size={14} /> 模块市场 <span className="mod-tab-count">{market.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={view === 'sources'} className={`mod-tab ${view === 'sources' ? 'active' : ''}`} onClick={() => setView('sources')} data-testid="open-sources">
                  <IconGlobe size={14} /> 软件源 <span className="mod-tab-count">{sources.length}</span>
                  {sourceErrorCount > 0 && <span className="mod-tab-alert" title={`${sourceErrorCount} 个源同步异常`} />}
                </button>
              </nav>

              <div className="actions">
                {view === 'sources' ? (
                  <>
                    <button type="button" onClick={() => void run('已同步全部启用源', async () => { await api.syncModuleSources(); await reloadAll(false) })}>
                      <IconRefresh size={14} /> 同步全部
                    </button>
                    <button type="button" className="primary" onClick={() => setEditingSource('new')} data-testid="add-source">
                      添加自定义源
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setShowLocalModal(true)} data-testid="open-local-install">
                      <IconFolder size={14} /> 本地安装
                    </button>
                    <button type="button" onClick={() => void run(view === 'market' ? '已同步并刷新市场' : '已刷新模块列表', () => reloadAll(view === 'market'))}>
                      <IconRefresh size={14} /> {view === 'market' ? '同步刷新' : '刷新'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {view === 'installed' && (
              <InstalledView
                modules={modules}
                market={market}
                loading={loading}
                onSelect={setSelectedId}
                onOpenMarket={() => setView('market')}
                onOpenLocal={() => setShowLocalModal(true)}
                onReload={() => reloadAll(false)}
              />
            )}
            {view === 'market' && (
              <MarketView
                market={market}
                sources={sources}
                loading={marketLoading}
                onPickSource={setInstallPicker}
                onOpenSources={() => setView('sources')}
                onReload={() => reloadAll(false)}
              />
            )}
            {view === 'sources' && (
              <SourcesView
                sources={sources}
                onEdit={setEditingSource}
                onReload={() => reloadAll(false)}
              />
            )}
          </div>
        )}
      </div>

      {editingSource && (
        <SourceFormModal
          source={editingSource === 'new' ? null : editingSource}
          onClose={() => setEditingSource(null)}
          onSaved={async () => { setEditingSource(null); await reloadAll(false) }}
        />
      )}
      {showLocalModal && (
        <LocalInstallModal
          onClose={() => setShowLocalModal(false)}
          onInstalled={async () => { setShowLocalModal(false); await reloadAll(false); setView('installed') }}
        />
      )}
      {installPicker && (
        <SourcePickerModal
          module={installPicker}
          onClose={() => setInstallPicker(null)}
          onInstall={async (sourceId, version) => {
            const target = installPicker
            setInstallPicker(null)
            await run(`已从 ${sourceId} 安装 ${target.name}@${version}`, async () => {
              await api.installModule({ id: target.id, sourceId, version })
              await reloadAll(false)
            })
          }}
        />
      )}
    </div>
  )
}
