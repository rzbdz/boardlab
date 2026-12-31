/** Local module install Dialog: 链接 / 复制, the path with 检查, the module found there, inline errors and install. */
import { Button, Dialog, Field, KvList, Segmented } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { useLocalInstall } from './useLocalInstall.ts'

export interface LocalInstallDialogProps {
  onClose: () => void
  /** Called after the module was installed. */
  onInstalled: () => Promise<void>
}

export const LocalInstallDialog = overridable('LocalInstallDialog', function LocalInstallDialog({ onClose, onInstalled }: LocalInstallDialogProps) {
  const local = useLocalInstall(onInstalled)
  const { mode, path, busy, checking } = local

  return (
    <Dialog
      title="本地安装"
      description="从本机目录或压缩包安装模块，可先检查清单再安装。"
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!path.trim() || busy || checking} onClick={() => void local.install()}>
            安装
          </Button>
        </>
      )}
    >
      <form
        className="stack-16"
        onSubmit={event => {
          event.preventDefault()
          void local.install()
        }}
      >
        <Field
          label="安装方式"
          hint={mode === 'link'
            ? '以软链接指向本地目录，修改代码后重新加载即可生效。'
            : '将本地目录或 .tgz 压缩包复制到 boardd 目录中独立运行。'}
        >
          <Segmented
            label="本地安装方式"
            value={mode}
            onChange={local.setMode}
            options={[
              { key: 'link', label: '链接' },
              { key: 'copy', label: '复制' },
            ]}
            fullWidth
          />
        </Field>

        <Field label={mode === 'link' ? '本地目录路径' : '本地目录或 .tgz 路径'} htmlFor="local-mod-path">
          <div className="mod-path-row">
            <input
              id="local-mod-path"
              className="input mono"
              value={path}
              onChange={event => local.setPath(event.target.value)}
              placeholder={mode === 'link' ? '/path/to/my-module' : '/path/to/my-module.tgz'}
              required
            />
            <Button disabled={!path.trim() || checking || busy} onClick={() => void local.inspect()}>
              {checking ? '检查中…' : '检查'}
            </Button>
          </div>
        </Field>

        {local.error && <p className="mod-inline-error">{local.error}</p>}

        {local.preview && (
          <div className="mod-local-preview">
            <KvList items={local.previewItems} />
          </div>
        )}
      </form>
    </Dialog>
  )
})
