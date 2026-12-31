/** Add / edit module source Dialog: name, address, token (password) and skip-TLS Switch. */
import type { ModuleSource } from '../../../shared/types.ts'
import { Button, Dialog, Field, Switch } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { useSourceForm } from './useSourceForm.ts'

export interface SourceFormDialogProps {
  /** The source to edit; null to add one. */
  source: ModuleSource | null
  onClose: () => void
  /** Called after the source was saved. */
  onSaved: () => Promise<void>
}

export const SourceFormDialog = overridable('SourceFormDialog', function SourceFormDialog({ source, onClose, onSaved }: SourceFormDialogProps) {
  const form = useSourceForm(source, onSaved)

  return (
    <Dialog
      title={source ? '编辑来源' : '添加来源'}
      description="支持提供 registry.json 的 HTTP(S)、GitLab 或 file:// 地址。"
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!form.canSubmit} onClick={() => void form.submit()}>
            {source ? '保存' : '添加来源'}
          </Button>
        </>
      )}
    >
      <form
        className="stack-16"
        onSubmit={event => {
          event.preventDefault()
          void form.submit()
        }}
      >
        <Field label="名称" htmlFor="source-name">
          <input
            id="source-name"
            className="input"
            value={form.name}
            onChange={event => form.setName(event.target.value)}
            placeholder="例如：团队内部源"
            required
          />
        </Field>

        <Field label="地址" htmlFor="source-url">
          <input
            id="source-url"
            className="input mono"
            value={form.url}
            onChange={event => form.setUrl(event.target.value)}
            placeholder="https://example.com/registry.json"
            required
          />
        </Field>

        <Field label="访问令牌" htmlFor="source-token" hint="私有仓库可填写只读令牌，可留空。">
          <input
            id="source-token"
            className="input"
            type="password"
            autoComplete="off"
            value={form.token}
            onChange={event => form.setToken(event.target.value)}
            placeholder={source?.hasToken ? '已保存' : '可选'}
          />
        </Field>

        <div className="mod-switch-row">
          <div className="mod-switch-text">
            <span className="field-label">跳过 TLS 校验</span>
            <span className="mod-warn-hint">
              仅在自签名证书的内网环境开启，跳过校验会降低连接安全性。
            </span>
          </div>
          <Switch
            checked={form.insecureTls}
            label="跳过 TLS 校验"
            onChange={form.setInsecureTls}
          />
        </div>
      </form>
    </Dialog>
  )
})
