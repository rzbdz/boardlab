/** Modals for temporary Modules page: SourceFormModal, SourcePickerModal, LocalInstallModal. */
import { useState, type FormEvent } from 'react'
import type { LocalModulePreview, MarketModule, ModuleSource } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, Dialog, IconDownload, Segmented, formatTime } from '../../components/index.ts'

export function SourceFormModal({
  source,
  onClose,
  onSaved,
}: {
  source: ModuleSource | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { run } = useShell()
  const [name, setName] = useState(source?.name ?? '')
  const [url, setUrl] = useState(source?.url ?? '')
  const [token, setToken] = useState('')
  const [insecureTls, setInsecureTls] = useState(source?.insecureTls ?? false)

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!name.trim() || !url.trim()) return
    await run(source ? '已更新软件源' : '已添加软件源', async () => {
      const saved = await api.saveModuleSource({
        id: source?.id,
        name: name.trim(),
        url: url.trim(),
        token: token.trim() ? token.trim() : undefined,
        insecureTls,
      })
      try { await api.syncModuleSources(saved.id) } catch {}
      await onSaved()
    })
  }

  return (
    <Dialog
      title={source ? `编辑软件源 · ${source.name}` : '添加自定义软件源'}
      description="支持任意提供标准 registry.json 的 HTTP(S) 或 file:// 地址。"
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!name.trim() || !url.trim()} onClick={() => void submit()}>
            {source ? '保存修改' : '添加并同步'}
          </Button>
        </>
      )}
    >
      <div className="legacy-scope">
        <form className="form" onSubmit={submit}>
          <label><span>源名称</span><input value={name} onChange={e => setName(e.target.value)} placeholder="例如：团队内部 GitLab 源" required /></label>
          <label><span>索引地址（registry.json 或 GitLab .git 地址）</span><input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://gitlab.example/boardlab-hub.git" required /></label>
          <label>
            <span>访问令牌（PRIVATE-TOKEN，可选）</span>
            <input type="password" value={token} onChange={e => setToken(e.target.value)} placeholder={source?.hasToken ? '已配置（留空保持不变）' : '私有 GitLab 仓库可填只读 Token'} autoComplete="off" />
          </label>
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={insecureTls} onChange={e => setInsecureTls(e.target.checked)} style={{ width: 'auto', height: 'auto', margin: 0 }} />
            <span>跳过 TLS 证书校验（适用于自签名或内网证书异常的 HTTPS 源）</span>
          </label>
        </form>
      </div>
    </Dialog>
  )
}

export function SourcePickerModal({
  module,
  onClose,
  onInstall,
}: {
  module: MarketModule
  onClose: () => void
  onInstall: (sourceId: string, version: string) => Promise<void>
}) {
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
      description={`${module.id} · 当前在 ${module.sources.length} 个软件源中可用`}
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={() => void onInstall(activeOffer.sourceId, selectedVersion)}>
            <IconDownload size={14} /> 从所选源安装 (v{selectedVersion})
          </Button>
        </>
      )}
    >
      <div className="legacy-scope">
        <div className="stack" style={{ gap: 14 }}>
          <div className="source-picker-list" role="radiogroup" aria-label="选择模块源">
            {module.sources.map(offer => {
              const checked = offer.sourceId === activeOffer.sourceId
              const isCurrent = module.installed?.sourceId === offer.sourceId
              return (
                <label key={offer.sourceId} className={`source-picker-item ${checked ? 'selected' : ''}`}>
                  <input type="radio" name="module-source" checked={checked} onChange={() => chooseSource(offer.sourceId)} />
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
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
              <span>目标版本</span>
              <select value={selectedVersion} onChange={e => setSelectedVersion(e.target.value)}>
                {activeOffer.versions.map(v => (
                  <option key={v.version} value={v.version}>
                    v{v.version}{v.publishedAt ? ` · ${formatTime(v.publishedAt)}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export function LocalInstallModal({
  onClose,
  onInstalled,
}: {
  onClose: () => void
  onInstalled: () => Promise<void>
}) {
  const { run, toast } = useShell()
  const [mode, setMode] = useState<'link' | 'copy'>('link')
  const [path, setPath] = useState('')
  const [preview, setPreview] = useState<LocalModulePreview | null>(null)
  const [checking, setChecking] = useState(false)

  const handleInspect = async () => {
    if (!path.trim()) return
    setChecking(true)
    setPreview(null)
    try {
      setPreview(await api.inspectLocalModule(path.trim()))
    } catch (e) {
      toast((e as Error).message, true)
    } finally {
      setChecking(false)
    }
  }

  const handleInstall = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!path.trim()) return
    await run(mode === 'link' ? '已挂载本地开发模块' : '已导入本地模块', async () => {
      await api.installModule({ localPath: path.trim(), mode })
      await onInstalled()
    })
  }

  return (
    <Dialog
      title="本地安装 / 开发挂载"
      description="面向模块开发者：支持软链接热重载或离线导入本地包。"
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!path.trim()} onClick={() => void handleInstall()}>
            {mode === 'link' ? '挂载到实验台' : '导入并安装'}
          </Button>
        </>
      )}
    >
      <div className="legacy-scope">
        <form className="form" onSubmit={handleInstall}>
          <Segmented
            label="安装模式"
            value={mode}
            onChange={v => { setMode(v); setPreview(null) }}
            options={[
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
              <input value={path} onChange={e => { setPath(e.target.value); setPreview(null) }} placeholder={mode === 'link' ? '/home/troy/repo/my-module' : '/path/to/my-module-0.1.0.tgz'} required />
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
      </div>
    </Dialog>
  )
}
