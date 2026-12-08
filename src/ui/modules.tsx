/** Modules workbench: Installed modules, Multi-source Marketplace, Registry Sources, and Local Developer Install. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { LocalModulePreview, MarketModule, ModuleInfo, ModuleSource, State } from '../shared/types.ts'
import { api } from './api.ts'
import {
  IconArrowLeft, IconDownload, IconFolder, IconGlobe, IconRefresh,
  IconSliders, IconStore, IconTrash,
} from './icons.tsx'

type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>

export interface ModulesUiPrimitives {
  Pill: (props: { tone: 'ok' | 'warn' | 'mine' | 'err', children: ReactNode }) => ReactNode
  Section: (props: { title: string, extra?: ReactNode, children: ReactNode }) => ReactNode
  Dialog: (props: { title: string, subtitle?: string, size?: 'sm' | 'md' | 'lg', onClose: () => void, actions: ReactNode, children: ReactNode }) => ReactNode
  SegTabs: <T extends string>(props: { label: string, value: T, onChange: (value: T) => void, items: Array<{ key: T, label: ReactNode }> }) => ReactNode
  ScriptSlots: (props: { state: State, onPrompt: (prompt: any) => void, onRun: Run }) => ReactNode
  time: (iso: string | null) => string
}

function sourceOriginLabel(mod: ModuleInfo): string {
  if (mod.installKind === 'local-link') return '本地开发 (Link)'
  if (mod.installKind === 'local-copy') return '本地导入'
  if (mod.sourceName) return mod.sourceName
  if (mod.sourceId) return mod.sourceId
  return '本地'
}

export function ModulesTab(props: {
  state: State
  onPrompt: (prompt: any) => void
  onRun: Run
  onError: (text: string) => void
  ui: ModulesUiPrimitives
}) {
  const { Pill, Dialog, SegTabs, time } = props.ui
  const [view, setView] = useState<'installed' | 'market' | 'sources'>('installed')
  const [modules, setModules] = useState<ModuleInfo[]>([])
  const [sources, setSources] = useState<ModuleSource[]>([])
  const [market, setMarket] = useState<MarketModule[]>([])
  const [loading, setLoading] = useState(true)
  const [marketLoading, setMarketLoading] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [marketCategory, setMarketCategory] = useState<string>('all')
  const [marketSourceFilter, setMarketSourceFilter] = useState<string>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [showLocalModal, setShowLocalModal] = useState(false)
  const [editingSource, setEditingSource] = useState<ModuleSource | 'new' | null>(null)
  const [installPicker, setInstallPicker] = useState<MarketModule | null>(null)

  const loadInstalled = useCallback(async () => {
    try {
      const [modRes, srcRes] = await Promise.all([api.modules(), api.moduleSources().catch(() => ({ sources: [] }))])
      setModules(modRes.modules)
      setSources(srcRes.sources)
    } catch (e) {
      props.onError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [props.onError])

  const loadMarket = useCallback(async (refresh = false) => {
    setMarketLoading(true)
    try {
      const [marketRes, srcRes] = await Promise.all([api.moduleMarket(refresh), api.moduleSources()])
      setMarket(marketRes.modules)
      setSources(srcRes.sources)
    } catch (e) {
      props.onError((e as Error).message)
    } finally {
      setMarketLoading(false)
    }
  }, [props.onError])

  useEffect(() => {
    void loadInstalled()
    void loadMarket(false)
  }, [loadInstalled, loadMarket])

  const reloadAll = useCallback(async (refreshRemote = false) => {
    await Promise.all([loadInstalled(), loadMarket(refreshRemote)])
  }, [loadInstalled, loadMarket])

  const selected = modules.find(m => m.manifest.id === selectedId)
  if (selected) {
    return (
      <ModuleDetailView
        module={selected}
        state={props.state}
        onPrompt={props.onPrompt}
        onBack={() => { setSelectedId(null); void reloadAll(false) }}
        onRefresh={() => reloadAll(false)}
        onRun={props.onRun}
        onError={props.onError}
        ui={props.ui}
      />
    )
  }

  const categories = ['all', ...new Set(modules.map(m => m.manifest.category))]
  const filteredInstalled = categoryFilter === 'all' ? modules : modules.filter(m => m.manifest.category === categoryFilter)
  const activeCount = modules.filter(m => m.enabled && m.running).length
  const sourceErrorCount = sources.filter(s => s.enabled && s.lastError).length

  const marketCategories = ['all', ...new Set(market.map(m => m.category))]
  const q = searchQuery.trim().toLowerCase()
  const filteredMarket = market.filter(m => {
    if (marketCategory !== 'all' && m.category !== marketCategory) return false
    if (marketSourceFilter !== 'all' && !m.sources.some(s => s.sourceId === marketSourceFilter)) return false
    if (q) {
      const hay = `${m.id} ${m.name} ${m.description ?? ''} ${m.contracts.join(' ')}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const marketById = new Map(market.map(m => [m.id, m]))

  return (
    <div className="mod-shell">
      {/* Unified top navigation & primary actions */}
      <div className="mod-bar">
        <nav className="mod-tabs" role="tablist" aria-label="模块管理视图">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'installed'}
            className={`mod-tab ${view === 'installed' ? 'active' : ''}`}
            onClick={() => setView('installed')}
          >
            已安装 <span className="mod-tab-count">{modules.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'market'}
            className={`mod-tab ${view === 'market' ? 'active' : ''}`}
            onClick={() => setView('market')}
          >
            <IconStore size={14} /> 模块市场 <span className="mod-tab-count">{market.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'sources'}
            className={`mod-tab ${view === 'sources' ? 'active' : ''}`}
            onClick={() => setView('sources')}
            data-testid="open-sources"
          >
            <IconGlobe size={14} /> 软件源 <span className="mod-tab-count">{sources.length}</span>
            {sourceErrorCount > 0 && <span className="mod-tab-alert" title={`${sourceErrorCount} 个源同步异常`} />}
          </button>
        </nav>

        <div className="actions">
          {view === 'sources' ? (
            <>
              <button onClick={() => props.onRun('已同步全部启用源', async () => { await api.syncModuleSources(); await reloadAll(false) })}>
                <IconRefresh size={14} /> 同步全部
              </button>
              <button className="primary" onClick={() => setEditingSource('new')} data-testid="add-source">
                添加自定义源
              </button>
            </>
          ) : (
            <>
              <button onClick={() => setShowLocalModal(true)} data-testid="open-local-install">
                <IconFolder size={14} /> 本地安装
              </button>
              <button onClick={() => props.onRun(view === 'market' ? '已同步并刷新市场' : '已刷新模块列表', () => reloadAll(view === 'market'))}>
                <IconRefresh size={14} /> {view === 'market' ? '同步刷新' : '刷新'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* View 1: Installed Modules */}
      {view === 'installed' && (
        <div className="stack">
          <div className="mod-filter-bar">
            <div className="mod-filter-pills" role="group" aria-label="按分类筛选">
              {categories.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`filter-pill ${categoryFilter === c ? 'active' : ''}`}
                  onClick={() => setCategoryFilter(c)}
                >
                  {c === 'all' ? '全部' : c}
                  <span>{c === 'all' ? modules.length : modules.filter(m => m.manifest.category === c).length}</span>
                </button>
              ))}
            </div>
            <span className="mod-summary-stat">
              <span className={`dot ${activeCount > 0 ? 'dot-ok' : 'dot-off'}`} />
              <strong>{activeCount}</strong> / {modules.length} 运行中
            </span>
          </div>

          {loading ? <p className="muted">加载模块中…</p> : !filteredInstalled.length ? (
            <div className="blank">
              <p><strong>还没有已安装的模块</strong></p>
              <p className="muted">可以从「模块市场」拉取官方或自定义源模块，或点击「本地安装」挂载本地开发目录。</p>
              <div className="actions">
                <button className="primary" onClick={() => setView('market')}>浏览模块市场</button>
                <button onClick={() => setShowLocalModal(true)}>本地安装</button>
              </div>
            </div>
          ) : (
            <div className="mod-grid">
              {filteredInstalled.map(mod => {
                const m = mod.manifest
                const marketEntry = marketById.get(m.id)
                const boundOffer = marketEntry?.sources.find(s => s.sourceId === mod.sourceId)
                const currentVer = mod.installedVersion ?? m.version
                const hasUpdate = Boolean(boundOffer && boundOffer.latestVersion !== currentVer)
                return (
                  <article key={m.id} className={`mod-card ${mod.enabled ? '' : 'is-disabled'}`}>
                    <header className="mod-card-head">
                      <div className="mod-card-ident">
                        <div className="mod-card-title-row">
                          <h3 className="module-card-title" onClick={() => setSelectedId(m.id)}>{m.name}</h3>
                          <span className="mod-ver mono">v{currentVer}</span>
                          {hasUpdate && boundOffer && (
                            <span className="mod-update-tag">→ v{boundOffer.latestVersion}</span>
                          )}
                        </div>
                        <div className="mod-card-sub">
                          <span className="mono">{m.id}</span>
                          <span className="sep">·</span>
                          <span>{m.category}</span>
                          <span className="sep">·</span>
                          <span className={mod.installKind === 'local-link' ? 'mod-origin-dev' : ''}>{sourceOriginLabel(mod)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={mod.enabled}
                        aria-label={mod.enabled ? `关闭 ${m.name}` : `开启 ${m.name}`}
                        className={`toggle-switch ${mod.enabled ? 'on' : ''}`}
                        onClick={() => props.onRun(mod.enabled ? '已关闭模块' : '已开启模块', async () => {
                          await api.toggleModule(m.id, !mod.enabled)
                          await reloadAll(false)
                        })}
                      />
                    </header>

                    <p className="mod-card-desc">{m.description || '无模块描述。'}</p>

                    <footer className="mod-card-foot">
                      <div className="mod-card-status">
                        <span className={`dot ${!mod.enabled ? 'dot-off' : mod.running ? 'dot-ok' : 'dot-err'}`} />
                        <span>{!mod.enabled ? '已关闭' : mod.running ? '运行中' : '启动中'}</span>
                        {mod.pid && <span className="muted mono">PID {mod.pid}</span>}
                        {m.contracts.length > 0 && (
                          <span className="mod-contract-inline mono">{m.contracts[0]}{m.contracts.length > 1 ? ` +${m.contracts.length - 1}` : ''}</span>
                        )}
                      </div>
                      <div className="actions">
                        {hasUpdate && boundOffer && (
                          <button
                            className="primary"
                            onClick={() => props.onRun(`已更新 ${m.name}`, async () => {
                              await api.installModule({ id: m.id, sourceId: boundOffer.sourceId, version: boundOffer.latestVersion })
                              await reloadAll(false)
                            })}
                          >
                            更新
                          </button>
                        )}
                        {mod.installKind === 'local-link' && (
                          <button
                            title="重新读取 manifest.json 并重启子进程"
                            onClick={() => props.onRun(`已重载 ${m.name}`, async () => {
                              await api.reloadModule(m.id)
                              await reloadAll(false)
                            })}
                          >
                            <IconRefresh size={13} /> 重载
                          </button>
                        )}
                        <button onClick={() => setSelectedId(m.id)}>
                          <IconSliders size={13} /> 设置
                        </button>
                      </div>
                    </footer>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* View 2: Multi-source Marketplace */}
      {view === 'market' && (
        <div className="stack">
          <div className="mod-filter-bar">
            <input
              className="mod-search"
              type="search"
              placeholder="搜索模块名称、ID 或契约…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
            <div className="mod-filter-pills" role="group" aria-label="按分类筛选">
              {marketCategories.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`filter-pill ${marketCategory === c ? 'active' : ''}`}
                  onClick={() => setMarketCategory(c)}
                >
                  {c === 'all' ? '全部分类' : c}
                </button>
              ))}
            </div>
            <select
              className="mod-source-select"
              aria-label="按软件源筛选"
              value={marketSourceFilter}
              onChange={e => setMarketSourceFilter(e.target.value)}
            >
              <option value="all">全部已启用源</option>
              {sources.filter(s => s.enabled).map(s => (
                <option key={s.id} value={s.id}>{s.name}{s.builtin ? '（内置）' : ''}</option>
              ))}
            </select>
          </div>

          {marketLoading && !market.length ? <p className="muted">正在同步模块市场索引…</p> : !filteredMarket.length ? (
            <div className="blank">
              <p><strong>没有匹配的模块</strong></p>
              <p className="muted">可以调整筛选条件，或切换到「软件源」检查源地址并同步索引。</p>
              <button onClick={() => setView('sources')}>前往软件源</button>
            </div>
          ) : (
            <div className="mod-grid">
              {filteredMarket.map(item => {
                const multiSource = item.sources.length > 1
                const primarySource = item.sources[0]!
                return (
                  <article key={item.id} className="mod-card">
                    <header className="mod-card-head">
                      <div className="mod-card-ident">
                        <div className="mod-card-title-row">
                          <h3>{item.name}</h3>
                          <span className="mod-ver mono">v{item.latestVersion}</span>
                          {item.installed && <Pill tone="ok">已安装</Pill>}
                        </div>
                        <div className="mod-card-sub">
                          <span className="mono">{item.id}</span>
                          <span className="sep">·</span>
                          <span>{item.category}</span>
                          {item.author && <><span className="sep">·</span><span>{item.author}</span></>}
                        </div>
                      </div>
                    </header>

                    <p className="mod-card-desc">{item.description || '无模块描述。'}</p>

                    <div className="mod-meta-strip">
                      <div className="mod-meta-pair">
                        <span className="label-inline">契约</span>
                        <span className="mono">{item.contracts.join(', ') || '—'}</span>
                      </div>
                      <div className="mod-meta-pair">
                        <span className="label-inline">来源</span>
                        <span>
                          {multiSource
                            ? `${primarySource.sourceName} 等 ${item.sources.length} 个源`
                            : primarySource.sourceName}
                        </span>
                      </div>
                    </div>

                    <footer className="mod-card-foot">
                      <div className="mod-card-status">
                        {item.installed ? (
                          <span className="muted">
                            已装 v{item.installed.version} · {item.installed.sourceName || (item.installed.installKind === 'local-link' ? '本地链接' : '本地')}
                          </span>
                        ) : (
                          <span className="muted">
                            {multiSource ? '多源可用，安装时可指定来源' : '点击即可从源拉取安装'}
                          </span>
                        )}
                      </div>
                      <div className="actions">
                        {multiSource || item.installed ? (
                          <button
                            className={item.installed ? '' : 'primary'}
                            onClick={() => setInstallPicker(item)}
                          >
                            <IconDownload size={13} /> {item.installed ? '切换源 / 版本' : '选择源安装'}
                          </button>
                        ) : (
                          <button
                            className="primary"
                            onClick={() => props.onRun(`已安装 ${item.name}`, async () => {
                              await api.installModule({ id: item.id, sourceId: primarySource.sourceId, version: primarySource.latestVersion })
                              await reloadAll(false)
                            })}
                          >
                            <IconDownload size={13} /> 安装
                          </button>
                        )}
                      </div>
                    </footer>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* View 3: Registry Sources (Full-width structured workspace view) */}
      {view === 'sources' && (
        <div className="stack narrow">
          <p className="mod-sources-intro">
            软件源提供模块索引（<code>registry.json</code>）与安装包下载地址。官方源默认内置且不可删除；添加多个源时，同名模块会在市场中自动聚合供你按源选择安装。
          </p>

          <div className="source-table">
            {sources.map(s => (
              <article key={s.id} className={`source-card ${s.enabled ? '' : 'is-disabled'}`}>
                <div className="source-card-top">
                  <div className="source-card-title">
                    <span className={`dot ${!s.enabled ? 'dot-off' : s.lastError ? 'dot-err' : 'dot-ok'}`} />
                    <strong>{s.name}</strong>
                    {s.builtin && <span className="kind-badge">官方内置</span>}
                    {s.hasToken && <span className="tag">已配 Token</span>}
                    {s.insecureTls && <span className="tag">跳过 TLS 校验</span>}
                    {!s.enabled && <span className="tag">已停用</span>}
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      onClick={() => props.onRun(`已同步 ${s.name}`, async () => {
                        await api.syncModuleSources(s.id)
                        await reloadAll(false)
                      })}
                    >
                      <IconRefresh size={13} /> 同步
                    </button>
                    {!s.builtin && (
                      <>
                        <button type="button" onClick={() => setEditingSource(s)}>编辑</button>
                        <button
                          type="button"
                          onClick={() => props.onRun(s.enabled ? '已停用源' : '已启用源', async () => {
                            await api.saveModuleSource({ id: s.id, name: s.name, url: s.url, enabled: !s.enabled })
                            await reloadAll(false)
                          })}
                        >
                          {s.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => props.onPrompt({
                            kind: 'confirm',
                            title: `删除软件源「${s.name}」`,
                            body: '删除后该源的本地索引缓存也会清除，已安装的模块不受影响。',
                            action: '删除源',
                            danger: true,
                            run: async () => {
                              await api.removeModuleSource(s.id)
                              await reloadAll(false)
                            },
                          })}
                        >
                          删除
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="source-card-meta">
                  <code className="source-card-url" title={s.url}>{s.url}</code>
                  <span className="source-card-time">
                    {s.lastSyncAt ? `上次同步 ${time(s.lastSyncAt)}` : '尚未同步'}
                  </span>
                </div>

                {s.lastError && (
                  <div className="source-card-notice">
                    <span className="source-notice-tag">同步提示</span>
                    <span>{s.lastError}</span>
                  </div>
                )}
              </article>
            ))}
          </div>
        </div>
      )}

      {editingSource && (
        <SourceFormModal
          source={editingSource === 'new' ? null : editingSource}
          onClose={() => setEditingSource(null)}
          onSaved={async () => { setEditingSource(null); await reloadAll(false) }}
          onRun={props.onRun}
          Dialog={Dialog}
        />
      )}

      {showLocalModal && (
        <LocalInstallModal
          onClose={() => setShowLocalModal(false)}
          onInstalled={async () => { setShowLocalModal(false); await reloadAll(false); setView('installed') }}
          onRun={props.onRun}
          onError={props.onError}
          Dialog={Dialog}
          SegTabs={SegTabs}
        />
      )}

      {installPicker && (
        <SourcePickerModal
          module={installPicker}
          onClose={() => setInstallPicker(null)}
          onInstall={async (sourceId, version) => {
            const target = installPicker
            setInstallPicker(null)
            await props.onRun(`已从 ${sourceId} 安装 ${target.name}@${version}`, async () => {
              await api.installModule({ id: target.id, sourceId, version })
              await reloadAll(false)
            })
          }}
          Dialog={Dialog}
          time={time}
        />
      )}
    </div>
  )
}

function SourceFormModal(props: {
  source: ModuleSource | null
  onClose: () => void
  onSaved: () => Promise<void>
  onRun: Run
  Dialog: ModulesUiPrimitives['Dialog']
}) {
  const { source, Dialog } = props
  const [name, setName] = useState(source?.name ?? '')
  const [url, setUrl] = useState(source?.url ?? '')
  const [token, setToken] = useState('')
  const [insecureTls, setInsecureTls] = useState(source?.insecureTls ?? false)

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!name.trim() || !url.trim()) return
    await props.onRun(source ? '已更新软件源' : '已添加软件源', async () => {
      const saved = await api.saveModuleSource({
        id: source?.id,
        name: name.trim(),
        url: url.trim(),
        token: token.trim() ? token.trim() : undefined,
        insecureTls,
      })
      try { await api.syncModuleSources(saved.id) } catch { /* keep saved source even if remote is temporarily down */ }
      await props.onSaved()
    })
  }

  return (
    <Dialog
      title={source ? `编辑软件源 · ${source.name}` : '添加自定义软件源'}
      subtitle="支持任意提供标准 registry.json 的 HTTP(S) 或 file:// 地址。"
      size="md"
      onClose={props.onClose}
      actions={(
        <>
          <button type="button" onClick={props.onClose}>取消</button>
          <button type="button" className="primary" disabled={!name.trim() || !url.trim()} onClick={() => void submit()}>
            {source ? '保存修改' : '添加并同步'}
          </button>
        </>
      )}
    >
      <form className="form" onSubmit={submit}>
        <label>
          <span>源名称</span>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="例如：团队内部 GitLab 源" required />
        </label>
        <label>
          <span>索引地址（registry.json 或 GitLab .git 地址）</span>
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://gitlab.dc.com:8443/troy/boardlab-hub.git" required />
        </label>
        <label>
          <span>访问令牌（PRIVATE-TOKEN，可选）</span>
          <input
            type="password"
            value={token}
            onChange={e => setToken(e.target.value)}
            placeholder={source?.hasToken ? '已配置（留空保持不变）' : '私有 GitLab 仓库可填只读 Token'}
            autoComplete="off"
          />
        </label>
        <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={insecureTls}
            onChange={e => setInsecureTls(e.target.checked)}
            style={{ width: 'auto', height: 'auto', margin: 0 }}
          />
          <span>跳过 TLS 证书校验（适用于自签名或内网证书异常的 HTTPS 源）</span>
        </label>
      </form>
    </Dialog>
  )
}

function SourcePickerModal(props: {
  module: MarketModule
  onClose: () => void
  onInstall: (sourceId: string, version: string) => Promise<void>
  Dialog: ModulesUiPrimitives['Dialog']
  time: ModulesUiPrimitives['time']
}) {
  const { module, Dialog, time } = props
  const [selectedSourceId, setSelectedSourceId] = useState(module.sources[0]!.sourceId)
  const activeOffer = module.sources.find(s => s.sourceId === selectedSourceId) ?? module.sources[0]!
  const [selectedVersion, setSelectedVersion] = useState(activeOffer.latestVersion)

  const chooseSource = (sourceId: string) => {
    setSelectedSourceId(sourceId)
    const next = module.sources.find(s => s.sourceId === sourceId)
    if (next) setSelectedVersion(next.latestVersion)
  }

  return (
    <Dialog
      title={`安装 ${module.name}`}
      subtitle={`${module.id} · 当前在 ${module.sources.length} 个软件源中可用`}
      size="md"
      onClose={props.onClose}
      actions={(
        <>
          <button type="button" onClick={props.onClose}>取消</button>
          <button type="button" className="primary" onClick={() => void props.onInstall(activeOffer.sourceId, selectedVersion)}>
            <IconDownload size={14} /> 从所选源安装 (v{selectedVersion})
          </button>
        </>
      )}
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="source-picker-list" role="radiogroup" aria-label="选择模块源">
          {module.sources.map(offer => {
            const checked = offer.sourceId === activeOffer.sourceId
            const isCurrent = module.installed?.sourceId === offer.sourceId
            return (
              <label key={offer.sourceId} className={`source-picker-item ${checked ? 'selected' : ''}`}>
                <input
                  type="radio"
                  name="module-source"
                  checked={checked}
                  onChange={() => chooseSource(offer.sourceId)}
                />
                <div className="grow">
                  <div className="badge-row">
                    <strong>{offer.sourceName}</strong>
                    {offer.builtin && <span className="kind-badge">官方内置</span>}
                    {isCurrent && <span className="tag">当前来源</span>}
                  </div>
                  <small>最新 v{offer.latestVersion} · 共 {offer.versions.length} 个版本</small>
                </div>
                <span className="slot-tag">v{offer.latestVersion}</span>
              </label>
            )
          })}
        </div>

        {activeOffer.versions.length > 0 && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, color: 'var(--fg-2)' }}>
            <span>目标版本</span>
            <select value={selectedVersion} onChange={e => setSelectedVersion(e.target.value)}>
              {activeOffer.versions.map(v => (
                <option key={v.version} value={v.version}>
                  v{v.version}{v.publishedAt ? ` · ${time(v.publishedAt)}` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </Dialog>
  )
}

function LocalInstallModal(props: {
  onClose: () => void
  onInstalled: () => Promise<void>
  onRun: Run
  onError: (text: string) => void
  Dialog: ModulesUiPrimitives['Dialog']
  SegTabs: ModulesUiPrimitives['SegTabs']
}) {
  const { Dialog, SegTabs } = props
  const [mode, setMode] = useState<'link' | 'copy'>('link')
  const [path, setPath] = useState('')
  const [preview, setPreview] = useState<LocalModulePreview | null>(null)
  const [checking, setChecking] = useState(false)

  const handleInspect = async () => {
    if (!path.trim()) return
    setChecking(true)
    setPreview(null)
    try {
      const res = await api.inspectLocalModule(path.trim())
      setPreview(res)
    } catch (e) {
      props.onError((e as Error).message)
    } finally {
      setChecking(false)
    }
  }

  const handleInstall = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!path.trim()) return
    await props.onRun(mode === 'link' ? '已挂载本地开发模块' : '已导入本地模块', async () => {
      await api.installModule({ localPath: path.trim(), mode })
      await props.onInstalled()
    })
  }

  return (
    <Dialog
      title="本地安装 / 开发挂载"
      subtitle="面向模块开发者：支持软链接热重载或离线导入本地包。"
      size="md"
      onClose={props.onClose}
      actions={(
        <>
          <button type="button" onClick={props.onClose}>取消</button>
          <button type="button" className="primary" disabled={!path.trim()} onClick={() => void handleInstall()}>
            {mode === 'link' ? '挂载到实验台' : '导入并安装'}
          </button>
        </>
      )}
    >
      <form className="form" onSubmit={handleInstall}>
        <SegTabs
          label="安装模式"
          value={mode}
          onChange={v => { setMode(v); setPreview(null) }}
          items={[
            { key: 'link', label: '开发链接 (Link · 推荐)' },
            { key: 'copy', label: '本地包导入 (.tgz / 目录)' },
          ]}
        />
        <p className="muted" style={{ fontSize: 12.5 }}>
          {mode === 'link'
            ? '以软链接指向本地源码目录，改完代码后在已安装卡片点「重载」即可秒级生效。'
            : '将本地 .tgz 压缩包或目录复制到 boardd 受管目录中独立运行。'}
        </p>
        <label>
          <span>{mode === 'link' ? '本地模块目录路径' : '本地目录或 .tgz 压缩包路径'}</span>
          <div className="actions" style={{ flexWrap: 'nowrap' }}>
            <input
              value={path}
              onChange={e => { setPath(e.target.value); setPreview(null) }}
              placeholder={mode === 'link' ? '/home/troy/repo/my-module' : '/path/to/my-module-0.1.0.tgz'}
              required
            />
            <button type="button" disabled={!path.trim() || checking} onClick={() => void handleInspect()}>
              {checking ? '校验中…' : '校验预览'}
            </button>
          </div>
        </label>

        {preview && (
          <div className="local-preview">
            <div className="badge-row">
              <strong>{preview.manifest.name}</strong>
              <span className="slot-tag">v{preview.manifest.version}</span>
              <span className="tag">{preview.manifest.category}</span>
              {preview.alreadyInstalled && <span className="mod-update-tag">将覆盖已装版本</span>}
            </div>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>{preview.manifest.description || '无描述'}</p>
            <div className="contracts-row" style={{ marginTop: 6 }}>
              <span className="mono" style={{ fontSize: 12 }}>{preview.manifest.id}</span>
              {preview.manifest.contracts.map(c => <span key={c} className="tag">{c}</span>)}
            </div>
          </div>
        )}
      </form>
    </Dialog>
  )
}

function formatBytes(size: number | null): string {
  if (size === null || !Number.isFinite(size)) return '未知大小'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(2)} MB`
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function ModuleDetailView(props: {
  module: ModuleInfo
  state: State
  onPrompt: (prompt: any) => void
  onBack: () => void
  onRefresh: () => Promise<void>
  onRun: Run
  onError: (text: string) => void
  ui: ModulesUiPrimitives
}) {
  const { Pill, Section, ScriptSlots, time } = props.ui
  const m = props.module.manifest
  const fields = m.ui?.fields ?? []
  const actions = m.ui?.actions ?? []
  const files = props.module.files ?? []
  const editMode = Boolean(m.ui?.editMode && fields.length > 0)

  const buildInitialConfig = (raw: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...raw }
    for (const f of fields) {
      if ((next[f.key] === undefined || next[f.key] === null || next[f.key] === '') && f.default !== undefined) {
        next[f.key] = f.default
      }
    }
    return next
  }

  const [config, setConfig] = useState<Record<string, unknown>>(() => buildInitialConfig({}))
  const [savedConfig, setSavedConfig] = useState<Record<string, unknown>>(() => buildInitialConfig({}))
  const [editing, setEditing] = useState(!editMode)
  const [loading, setLoading] = useState(true)
  const [actionOutput, setActionOutput] = useState<string | null>(null)
  const [uploadingKey, setUploadingKey] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    setEditing(!editMode)
    api.moduleConfig(m.id)
      .then(res => {
        if (!mounted) return
        const merged = buildInitialConfig(res.config)
        setConfig(merged)
        setSavedConfig(merged)
      })
      .catch(e => props.onError((e as Error).message))
      .finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [m.id, editMode, props.onError])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    const patch: Record<string, unknown> = {}
    for (const f of fields) {
      patch[f.key] = config[f.key]
    }
    await props.onRun('已保存模块配置', async () => {
      const res = await api.saveModuleConfig(m.id, patch)
      const merged = buildInitialConfig(res.config)
      setConfig(merged)
      setSavedConfig(merged)
      if (editMode) setEditing(false)
    })
  }

  const handleRestoreDefaults = () => {
    const defaults: Record<string, unknown> = { ...config }
    for (const f of fields) {
      if (f.default !== undefined) defaults[f.key] = f.default
    }
    setConfig(defaults)
  }

  const handleAction = async (actionId: string, label: string) => {
    setActionOutput(null)
    await props.onRun(`${label}完成`, async () => {
      const res = await api.runModuleAction(m.id, actionId)
      setActionOutput(JSON.stringify(res, null, 2))
    })
  }

  const handleFileUpload = async (key: string, label: string, file: File) => {
    setUploadingKey(key)
    try {
      const buf = await file.arrayBuffer()
      const contentBase64 = arrayBufferToBase64(buf)
      await props.onRun(`已上传 ${label}`, async () => {
        await api.uploadModuleFile(m.id, key, file.name, contentBase64)
        await props.onRefresh()
      })
    } catch (e) {
      props.onError((e as Error).message)
    } finally {
      setUploadingKey(null)
    }
  }

  const handleFileRestore = async (key: string, label: string) => {
    await props.onRun(`已恢复 ${label} 为内置默认`, async () => {
      await api.restoreModuleFile(m.id, key)
      await props.onRefresh()
    })
  }

  return (
    <div className="stack narrow">
      <div className="module-detail-bar">
        <button onClick={props.onBack}><IconArrowLeft size={14} /> 返回模块</button>
        <span className="kind-badge">{m.category}</span>
        <h2>{m.name}</h2>
        <Pill tone={!props.module.enabled ? 'warn' : props.module.running ? 'ok' : 'err'}>
          {!props.module.enabled ? '已关闭' : props.module.running ? '运行中' : '未就绪'}
        </Pill>
        <div className="actions" style={{ marginLeft: 'auto' }}>
          {props.module.installKind === 'local-link' && (
            <button
              onClick={() => props.onRun('已重载模块', async () => {
                await api.reloadModule(m.id)
                props.onBack()
              })}
            >
              <IconRefresh size={14} /> 重载
            </button>
          )}
          <button
            className={props.module.enabled ? 'danger' : 'primary'}
            onClick={() => props.onRun(props.module.enabled ? '已关闭模块' : '已开启模块', async () => {
              await api.toggleModule(m.id, !props.module.enabled)
              props.onBack()
            })}
          >
            {props.module.enabled ? '关闭模块' : '开启模块'}
          </button>
        </div>
      </div>

      {files.length > 0 && (
        <Section title="模块内置固件与文件">
          <p className="muted" style={{ marginBottom: 12 }}>文件存放在当前模块目录内；上传替换后立即生效，也可随时恢复模块内置默认版本。</p>
          <div className="mod-files-list">
            {files.map(f => (
              <div key={f.key} className="mod-file-row">
                <div className="mod-file-main">
                  <div className="mod-file-head">
                    <strong>{f.label}</strong>
                    <span className={`source-chip ${f.isCustom ? 'dev' : 'official'}`}>
                      {f.isCustom ? '已上传自定义' : '模块内置默认'}
                    </span>
                  </div>
                  {f.description && <p className="muted" style={{ fontSize: 12.5 }}>{f.description}</p>}
                  <div className="mod-file-meta">
                    <code>{f.filename}</code>
                    <span>{formatBytes(f.size)}</span>
                    {f.sha256 && <code title={f.sha256}>sha256 {f.sha256.slice(0, 12)}…</code>}
                    {f.updatedAt && <span>更新于 {time(f.updatedAt)}</span>}
                  </div>
                </div>
                <div className="actions">
                  <label className="file-upload-btn">
                    <span>{uploadingKey === f.key ? '上传中…' : '上传替换'}</span>
                    <input
                      type="file"
                      accept={f.accept}
                      disabled={uploadingKey === f.key}
                      onChange={e => {
                        const picked = e.target.files?.[0]
                        e.target.value = ''
                        if (picked) void handleFileUpload(f.key, f.label, picked)
                      }}
                    />
                  </label>
                  {f.isCustom && (
                    <button type="button" onClick={() => void handleFileRestore(f.key, f.label)}>
                      恢复默认
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {(m.id === 'control-custom-slots' || m.id === 'power-custom-slots') ? (
        props.module.enabled
          ? <ScriptSlots state={props.state} onPrompt={props.onPrompt} onRun={props.onRun} />
          : <Section title={m.ui?.title || '自定义槽位'}><p className="muted">模块已关闭，启用后可管理自定义槽位并恢复对应槽位与板子显示。</p></Section>
      ) : (
        <Section
          title={m.ui?.title || '模块设置'}
          extra={editMode && !editing ? (
            <button type="button" onClick={() => setEditing(true)}>编辑</button>
          ) : undefined}
        >
          {m.ui?.description && <p className="muted" style={{ marginBottom: 14 }}>{m.ui.description}</p>}
          {loading ? <p className="muted">加载配置中…</p> : (
            <form className="form-grid" onSubmit={handleSave}>
              {fields.map(f => (
                <label key={f.key} className={f.type === 'text' ? 'span' : ''}>
                  <span>{f.label}</span>
                  {f.description && <small>{f.description}</small>}
                  {f.type === 'password' ? (
                    <input
                      type="password"
                      disabled={editMode && !editing}
                      value={String(config[f.key] ?? '')}
                      onChange={e => setConfig({ ...config, [f.key]: e.target.value })}
                      placeholder={f.placeholder}
                      autoComplete="off"
                    />
                  ) : f.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      disabled={editMode && !editing}
                      checked={Boolean(config[f.key])}
                      onChange={e => setConfig({ ...config, [f.key]: e.target.checked })}
                    />
                  ) : f.type === 'text' ? (
                    <textarea
                      rows={4}
                      disabled={editMode && !editing}
                      value={String(config[f.key] ?? '')}
                      onChange={e => setConfig({ ...config, [f.key]: e.target.value })}
                      placeholder={f.placeholder}
                    />
                  ) : (
                    <input
                      type={f.type === 'number' ? 'number' : 'text'}
                      disabled={editMode && !editing}
                      value={String(config[f.key] ?? '')}
                      onChange={e => setConfig({ ...config, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })}
                      placeholder={f.placeholder}
                      required={f.required}
                    />
                  )}
                </label>
              ))}

              <div className="actions span" style={{ paddingTop: 6 }}>
                {fields.length > 0 && (!editMode || editing) && <button className="primary">保存配置</button>}
                {editMode && editing && (
                  <>
                    <button type="button" onClick={handleRestoreDefaults}>恢复默认参数</button>
                    <button type="button" onClick={() => { setConfig(savedConfig); setEditing(false) }}>取消</button>
                  </>
                )}
                {actions.map(a => (
                  <button
                    key={a.id}
                    type="button"
                    className={a.danger ? 'danger' : ''}
                    onClick={() => handleAction(a.id, a.label)}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </form>
          )}

          {actionOutput && (
            <div style={{ marginTop: 16 }}>
              <span className="label-inline">动作执行返回</span>
              <pre>{actionOutput}</pre>
            </div>
          )}
        </Section>
      )}

      <Section
        title="模块元数据"
        extra={(
          <button
            className="danger"
            onClick={() => props.onPrompt({
              kind: 'confirm',
              title: `卸载模块 ${m.name}`,
              body: props.module.installKind === 'local-link'
                ? '将解除本地软链接并停止子进程，不会删除你的本地源码目录。卸载后该模块提供的槽位与板子也会随之隐藏。'
                : '将从受管目录删除该模块并停止子进程，该模块提供的槽位与板子也会随之隐藏。',
              action: '确认卸载',
              danger: true,
              run: async () => {
                await api.uninstallModule(m.id)
                props.onBack()
              },
            })}
          >
            <IconTrash size={14} /> 卸载模块
          </button>
        )}
      >
        <dl className="meta-grid">
          <dt>模块 ID</dt><dd><code>{m.id}</code></dd>
          <dt>版本</dt><dd><code>v{props.module.installedVersion ?? m.version}</code></dd>
          <dt>安装来源</dt><dd>{sourceOriginLabel(props.module)}</dd>
          <dt>入口命令</dt><dd><code>{m.entry}</code></dd>
          <dt>所在目录</dt><dd><code>{props.module.dir}</code></dd>
          <dt>提供契约</dt>
          <dd className="contracts-row">{m.contracts.map(c => <span key={c} className="tag">{c}</span>)}</dd>
        </dl>
      </Section>
    </div>
  )
}
