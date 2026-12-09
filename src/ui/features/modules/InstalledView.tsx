/** Installed modules sub-view for temporary Modules page. */
import { useState } from 'react'
import type { MarketModule, ModuleInfo } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { IconRefresh, IconSliders } from '../../components/index.ts'

export function sourceOriginLabel(mod: ModuleInfo): string {
  if (mod.installKind === 'local-link') return '本地开发 (Link)'
  if (mod.installKind === 'local-copy') return '本地导入'
  if (mod.sourceName) return mod.sourceName
  if (mod.sourceId) return mod.sourceId
  return '本地'
}

export function InstalledView({
  modules,
  market,
  loading,
  onSelect,
  onOpenMarket,
  onOpenLocal,
  onReload,
}: {
  modules: ModuleInfo[]
  market: MarketModule[]
  loading: boolean
  onSelect: (id: string) => void
  onOpenMarket: () => void
  onOpenLocal: () => void
  onReload: () => Promise<void>
}) {
  const { run } = useShell()
  const [categoryFilter, setCategoryFilter] = useState('all')
  const categories = ['all', ...new Set(modules.map(m => m.manifest.category))]
  const filteredInstalled = categoryFilter === 'all' ? modules : modules.filter(m => m.manifest.category === categoryFilter)
  const activeCount = modules.filter(m => m.enabled && m.running).length
  const marketById = new Map(market.map(m => [m.id, m]))

  return (
    <div className="stack">
      <div className="mod-filter-bar">
        <div className="mod-filter-pills" role="group" aria-label="按分类筛选">
          {categories.map(c => (
            <button key={c} type="button" className={`filter-pill ${categoryFilter === c ? 'active' : ''}`} onClick={() => setCategoryFilter(c)}>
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
            <button type="button" className="primary" onClick={onOpenMarket}>浏览模块市场</button>
            <button type="button" onClick={onOpenLocal}>本地安装</button>
          </div>
        </div>
      ) : (
        <div className="mod-grid">
          {filteredInstalled.map(mod => {
            const m = mod.manifest
            const boundOffer = marketById.get(m.id)?.sources.find(s => s.sourceId === mod.sourceId)
            const currentVer = mod.installedVersion ?? m.version
            const hasUpdate = Boolean(boundOffer && boundOffer.latestVersion !== currentVer)
            return (
              <article key={m.id} className={`mod-card ${mod.enabled ? '' : 'is-disabled'}`}>
                <header className="mod-card-head">
                  <div className="mod-card-ident">
                    <div className="mod-card-title-row">
                      <h3 className="module-card-title" onClick={() => onSelect(m.id)}>{m.name}</h3>
                      <span className="mod-ver mono">v{currentVer}</span>
                      {hasUpdate && boundOffer && <span className="mod-update-tag">→ v{boundOffer.latestVersion}</span>}
                    </div>
                    <div className="mod-card-sub">
                      <span className="mono">{m.id}</span>
                      <span>·</span>
                      <span>{m.category}</span>
                      <span>·</span>
                      <span className={mod.installKind === 'local-link' ? 'mod-origin-dev' : ''}>{sourceOriginLabel(mod)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mod.enabled}
                    aria-label={mod.enabled ? `关闭 ${m.name}` : `开启 ${m.name}`}
                    className={`toggle-switch ${mod.enabled ? 'on' : ''}`}
                    onClick={() => void run(mod.enabled ? '已关闭模块' : '已开启模块', async () => {
                      await api.toggleModule(m.id, !mod.enabled)
                      await onReload()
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
                        type="button"
                        className="primary"
                        onClick={() => void run(`已更新 ${m.name}`, async () => {
                          await api.installModule({ id: m.id, sourceId: boundOffer.sourceId, version: boundOffer.latestVersion })
                          await onReload()
                        })}
                      >
                        更新
                      </button>
                    )}
                    {mod.installKind === 'local-link' && (
                      <button
                        type="button"
                        title="重新读取 manifest.json 并重启子进程"
                        onClick={() => void run(`已重载 ${m.name}`, async () => {
                          await api.reloadModule(m.id)
                          await onReload()
                        })}
                      >
                        <IconRefresh size={13} /> 重载
                      </button>
                    )}
                    <button type="button" onClick={() => onSelect(m.id)}><IconSliders size={13} /> 设置</button>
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
