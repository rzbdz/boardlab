/** Module detail view for temporary Modules page. */
import { useEffect, useState, type FormEvent } from 'react'
import type { ModuleInfo } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { IconArrowLeft, IconRefresh, IconTrash, formatTime } from '../../components/index.ts'
import { sourceOriginLabel } from './InstalledView.tsx'
import { ScriptSlots } from './ScriptSlots.tsx'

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
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(binary)
}

export function ModuleDetailView({
  module,
  onBack,
  onRefresh,
}: {
  module: ModuleInfo
  onBack: () => void
  onRefresh: () => Promise<void>
}) {
  const { run, toast, confirm } = useShell()
  const m = module.manifest
  const fields = m.ui?.fields ?? []
  const actions = m.ui?.actions ?? []
  const files = module.files ?? []
  const editMode = Boolean(m.ui?.editMode && fields.length > 0)

  const buildInitialConfig = (raw: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...raw }
    for (const f of fields) {
      if ((next[f.key] === undefined || next[f.key] === null || next[f.key] === '') && f.default !== undefined) next[f.key] = f.default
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
      .catch(e => toast((e as Error).message, true))
      .finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [m.id, editMode, toast])

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    const patch: Record<string, unknown> = {}
    for (const f of fields) patch[f.key] = config[f.key]
    await run('已保存模块配置', async () => {
      const res = await api.saveModuleConfig(m.id, patch)
      const merged = buildInitialConfig(res.config)
      setConfig(merged)
      setSavedConfig(merged)
      if (editMode) setEditing(false)
    })
  }

  const handleRestoreDefaults = () => {
    const defaults: Record<string, unknown> = { ...config }
    for (const f of fields) if (f.default !== undefined) defaults[f.key] = f.default
    setConfig(defaults)
  }

  const handleAction = async (actionId: string, label: string) => {
    setActionOutput(null)
    await run(`${label}完成`, async () => {
      const res = await api.runModuleAction(m.id, actionId)
      setActionOutput(JSON.stringify(res, null, 2))
    })
  }

  const handleFileUpload = async (key: string, label: string, file: File) => {
    setUploadingKey(key)
    try {
      const contentBase64 = arrayBufferToBase64(await file.arrayBuffer())
      await run(`已上传 ${label}`, async () => {
        await api.uploadModuleFile(m.id, key, file.name, contentBase64)
        await onRefresh()
      })
    } catch (e) {
      toast((e as Error).message, true)
    } finally {
      setUploadingKey(null)
    }
  }

  return (
    <div className="stack narrow">
      <div className="module-detail-bar">
        <button type="button" onClick={onBack}><IconArrowLeft size={14} /> 返回模块</button>
        <span className="kind-badge">{m.category}</span>
        <h2>{m.name}</h2>
        <span className={`pill pill-${!module.enabled ? 'warn' : module.running ? 'ok' : 'err'}`}>
          <i />{!module.enabled ? '已关闭' : module.running ? '运行中' : '未就绪'}
        </span>
        <div className="actions" style={{ marginLeft: 'auto' }}>
          {module.installKind === 'local-link' && (
            <button type="button" onClick={() => void run('已重载模块', async () => { await api.reloadModule(m.id); onBack() })}>
              <IconRefresh size={14} /> 重载
            </button>
          )}
          <button
            type="button"
            className={module.enabled ? 'danger' : 'primary'}
            onClick={() => void run(module.enabled ? '已关闭模块' : '已开启模块', async () => { await api.toggleModule(m.id, !module.enabled); onBack() })}
          >
            {module.enabled ? '关闭模块' : '开启模块'}
          </button>
        </div>
      </div>

      {files.length > 0 && (
        <section className="panel">
          <header className="panel-head"><h3>模块内置固件与文件</h3></header>
          <p className="muted" style={{ marginBottom: 12 }}>文件存放在当前模块目录内；上传替换后立即生效，也可随时恢复模块内置默认版本。</p>
          <div className="mod-files-list">
            {files.map(f => (
              <div key={f.key} className="mod-file-row">
                <div>
                  <div className="mod-file-head">
                    <strong>{f.label}</strong>
                    <span className="source-chip">{f.isCustom ? '已上传自定义' : '模块内置默认'}</span>
                  </div>
                  {f.description && <p className="muted" style={{ fontSize: 12.5 }}>{f.description}</p>}
                  <div className="mod-file-meta">
                    <code>{f.filename}</code>
                    <span>{formatBytes(f.size)}</span>
                    {f.sha256 && <code title={f.sha256}>sha256 {f.sha256.slice(0, 12)}…</code>}
                    {f.updatedAt && <span>更新于 {formatTime(f.updatedAt)}</span>}
                  </div>
                </div>
                <div className="actions">
                  <label className="file-upload-btn">
                    <span>{uploadingKey === f.key ? '上传中…' : '上传替换'}</span>
                    <input
                      type="file"
                      accept={f.accept}
                      disabled={uploadingKey === f.key}
                      onChange={e => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void handleFileUpload(f.key, f.label, picked) }}
                    />
                  </label>
                  {f.isCustom && (
                    <button type="button" onClick={() => void run(`已恢复 ${f.label} 为内置默认`, async () => { await api.restoreModuleFile(m.id, f.key); await onRefresh() })}>
                      恢复默认
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {(m.id === 'control-custom-slots' || m.id === 'power-custom-slots') ? (
        module.enabled ? <ScriptSlots /> : (
          <section className="panel">
            <header className="panel-head"><h3>{m.ui?.title || '自定义槽位'}</h3></header>
            <p className="muted">模块已关闭，启用后可管理自定义槽位并恢复对应槽位与板子显示。</p>
          </section>
        )
      ) : (
        <section className="panel">
          <header className="panel-head">
            <h3>{m.ui?.title || '模块设置'}</h3>
            {editMode && !editing && <button type="button" onClick={() => setEditing(true)}>编辑</button>}
          </header>
          {m.ui?.description && <p className="muted" style={{ marginBottom: 14 }}>{m.ui.description}</p>}
          {loading ? <p className="muted">加载配置中…</p> : (
            <form className="form-grid" onSubmit={handleSave}>
              {fields.map(f => (
                <label key={f.key} className={f.type === 'text' ? 'span' : ''}>
                  <span>{f.label}</span>
                  {f.description && <small>{f.description}</small>}
                  {f.type === 'password' ? (
                    <input type="password" disabled={editMode && !editing} value={String(config[f.key] ?? '')} onChange={e => setConfig({ ...config, [f.key]: e.target.value })} placeholder={f.placeholder} autoComplete="off" />
                  ) : f.type === 'boolean' ? (
                    <input type="checkbox" disabled={editMode && !editing} checked={Boolean(config[f.key])} onChange={e => setConfig({ ...config, [f.key]: e.target.checked })} />
                  ) : f.type === 'text' ? (
                    <textarea rows={4} disabled={editMode && !editing} value={String(config[f.key] ?? '')} onChange={e => setConfig({ ...config, [f.key]: e.target.value })} placeholder={f.placeholder} />
                  ) : (
                    <input type={f.type === 'number' ? 'number' : 'text'} disabled={editMode && !editing} value={String(config[f.key] ?? '')} onChange={e => setConfig({ ...config, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })} placeholder={f.placeholder} required={f.required} />
                  )}
                </label>
              ))}
              <div className="actions span" style={{ paddingTop: 6 }}>
                {fields.length > 0 && (!editMode || editing) && <button type="submit" className="primary">保存配置</button>}
                {editMode && editing && (
                  <>
                    <button type="button" onClick={handleRestoreDefaults}>恢复默认参数</button>
                    <button type="button" onClick={() => { setConfig(savedConfig); setEditing(false) }}>取消</button>
                  </>
                )}
                {actions.map(a => (
                  <button key={a.id} type="button" className={a.danger ? 'danger' : ''} onClick={() => void handleAction(a.id, a.label)}>{a.label}</button>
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
        </section>
      )}

      <section className="panel">
        <header className="panel-head">
          <h3>模块元数据</h3>
          <button
            type="button"
            className="danger"
            onClick={() => confirm({
              title: `卸载模块 ${m.name}`,
              body: module.installKind === 'local-link'
                ? '将解除本地软链接并停止子进程，不会删除你的本地源码目录。卸载后该模块提供的槽位与板子也会随之隐藏。'
                : '将从受管目录删除该模块并停止子进程，该模块提供的槽位与板子也会随之隐藏。',
              action: '确认卸载',
              danger: true,
              toastLabel: '已卸载模块',
              run: async () => { await api.uninstallModule(m.id); onBack() },
            })}
          >
            <IconTrash size={14} /> 卸载模块
          </button>
        </header>
        <dl className="meta-grid">
          <dt>模块 ID</dt><dd><code>{m.id}</code></dd>
          <dt>版本</dt><dd><code>v{module.installedVersion ?? m.version}</code></dd>
          <dt>安装来源</dt><dd>{sourceOriginLabel(module)}</dd>
          <dt>入口命令</dt><dd><code>{m.entry}</code></dd>
          <dt>所在目录</dt><dd><code>{module.dir}</code></dd>
          <dt>提供契约</dt>
          <dd className="contracts-row">{m.contracts.map(c => <span key={c} className="tag">{c}</span>)}</dd>
        </dl>
      </section>
    </div>
  )
}
