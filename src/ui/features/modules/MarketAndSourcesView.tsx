/** Marketplace and Sources sub-views for temporary Modules page. */
import { useState } from 'react'
import type { MarketModule, ModuleSource } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { IconDownload, IconRefresh, formatTime } from '../../components/index.ts'

export function MarketView({
  market,
  sources,
  loading,
  onPickSource,
  onOpenSources,
  onReload,
}: {
  market: MarketModule[]
  sources: ModuleSource[]
  loading: boolean
  onPickSource: (item: MarketModule) => void
  onOpenSources: () => void
  onReload: () => Promise<void>
}) {
  const { run } = useShell()
  const [marketCategory, setMarketCategory] = useState('all')
  const [marketSourceFilter, setMarketSourceFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')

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

  return (
    <div className="stack">
      <div className="mod-filter-bar">
        <input className="mod-search" type="search" placeholder="搜索模块名称、ID 或契约…" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
        <div className="mod-filter-pills" role="group" aria-label="按分类筛选">
          {marketCategories.map(c => (
            <button key={c} type="button" className={`filter-pill ${marketCategory === c ? 'active' : ''}`} onClick={() => setMarketCategory(c)}>
              {c === 'all' ? '全部分类' : c}
            </button>
          ))}
        </div>
        <select className="mod-source-select" aria-label="按软件源筛选" value={marketSourceFilter} onChange={e => setMarketSourceFilter(e.target.value)}>
          <option value="all">全部已启用源</option>
          {sources.filter(s => s.enabled).map(s => <option key={s.id} value={s.id}>{s.name}{s.builtin ? '（内置）' : ''}</option>)}
        </select>
      </div>

      {loading && !market.length ? <p className="muted">正在同步模块市场索引…</p> : !filteredMarket.length ? (
        <div className="blank">
          <p><strong>没有匹配的模块</strong></p>
          <p className="muted">可以调整筛选条件，或切换到「软件源」检查源地址并同步索引。</p>
          <button type="button" onClick={onOpenSources}>前往软件源</button>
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
                      {item.installed && <span className="pill pill-ok"><i />已安装</span>}
                    </div>
                    <div className="mod-card-sub">
                      <span className="mono">{item.id}</span>
                      <span>·</span>
                      <span>{item.category}</span>
                      {item.author && <><span>·</span><span>{item.author}</span></>}
                    </div>
                  </div>
                </header>
                <p className="mod-card-desc">{item.description || '无模块描述。'}</p>
                <div className="mod-meta-strip">
                  <div className="mod-meta-pair"><span className="label-inline">契约</span><span className="mono">{item.contracts.join(', ') || '—'}</span></div>
                  <div className="mod-meta-pair">
                    <span className="label-inline">来源</span>
                    <span>{multiSource ? `${primarySource.sourceName} 等 ${item.sources.length} 个源` : primarySource.sourceName}</span>
                  </div>
                </div>
                <footer className="mod-card-foot">
                  <div className="mod-card-status">
                    {item.installed ? (
                      <span className="muted">已装 v{item.installed.version} · {item.installed.sourceName || (item.installed.installKind === 'local-link' ? '本地链接' : '本地')}</span>
                    ) : (
                      <span className="muted">{multiSource ? '多源可用，安装时可指定来源' : '点击即可从源拉取安装'}</span>
                    )}
                  </div>
                  <div className="actions">
                    {multiSource || item.installed ? (
                      <button type="button" className={item.installed ? '' : 'primary'} onClick={() => onPickSource(item)}>
                        <IconDownload size={13} /> {item.installed ? '切换源 / 版本' : '选择源安装'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => void run(`已安装 ${item.name}`, async () => {
                          await api.installModule({ id: item.id, sourceId: primarySource.sourceId, version: primarySource.latestVersion })
                          await onReload()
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
  )
}

export function SourcesView({
  sources,
  onEdit,
  onReload,
}: {
  sources: ModuleSource[]
  onEdit: (source: ModuleSource) => void
  onReload: () => Promise<void>
}) {
  const { run, confirm } = useShell()
  return (
    <div className="stack narrow">
      <p className="muted">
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
                <button type="button" onClick={() => void run(`已同步 ${s.name}`, async () => { await api.syncModuleSources(s.id); await onReload() })}>
                  <IconRefresh size={13} /> 同步
                </button>
                {!s.builtin && (
                  <>
                    <button type="button" onClick={() => onEdit(s)}>编辑</button>
                    <button type="button" onClick={() => void run(s.enabled ? '已停用源' : '已启用源', async () => { await api.saveModuleSource({ id: s.id, name: s.name, url: s.url, enabled: !s.enabled }); await onReload() })}>
                      {s.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => confirm({
                        title: `删除软件源「${s.name}」`,
                        body: '删除后该源的本地索引缓存也会清除，已安装的模块不受影响。',
                        action: '删除源',
                        danger: true,
                        toastLabel: '已删除软件源',
                        run: async () => { await api.removeModuleSource(s.id); await onReload() },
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
              <span className="muted" style={{ fontSize: 12 }}>{s.lastSyncAt ? `上次同步 ${formatTime(s.lastSyncAt)}` : '尚未同步'}</span>
            </div>
            {s.lastError && (
              <div className="source-card-notice">
                <strong>同步提示</strong>
                <span>{s.lastError}</span>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  )
}
