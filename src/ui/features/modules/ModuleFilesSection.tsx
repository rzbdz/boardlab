/** Module files section inside ModuleSheet: each file with 替换 (upload) and 恢复默认. */
import type { ModuleUiFileState } from '../../../shared/types.ts'
import { Button } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { formatBytes } from './moduleHelpers.tsx'
import { useModuleFiles } from './useModuleFiles.ts'

export interface ModuleFileRowProps {
  file: ModuleUiFileState
  /** Whether this file is being uploaded. */
  uploading: boolean
  busy: boolean
  /** Uploads the picked file in its place. */
  onReplace: (picked: File) => void
  /** 恢复默认, offered for a replaced file. */
  onRestore: () => void
}

export const ModuleFileRow = overridable('ModuleFileRow', function ModuleFileRow({ file: fileState, uploading, busy, onReplace, onRestore }: ModuleFileRowProps) {
  return (
    <div className="mod-file-item">
      <div className="mod-file-info">
        <div className="mod-file-label">
          <span>{fileState.label}</span>
          {fileState.isCustom && <span className="mod-file-custom">自定义</span>}
        </div>
        <div className="mod-file-sub mono">
          {fileState.filename}，{formatBytes(fileState.size)}
        </div>
      </div>
      <div className="mod-file-actions">
        <label className={`btn mod-file-upload ${uploading || busy ? 'is-disabled' : ''}`.trim()}>
          <span>{uploading ? '上传中…' : '替换'}</span>
          <input
            type="file"
            accept={fileState.accept}
            disabled={uploading || busy}
            onChange={event => {
              const picked = event.target.files?.[0]
              event.target.value = ''
              if (picked) onReplace(picked)
            }}
          />
        </label>
        {fileState.isCustom && (
          <Button disabled={busy || uploading} onClick={onRestore}>
            恢复默认
          </Button>
        )}
      </div>
    </div>
  )
})

export interface ModuleFilesSectionProps {
  moduleId: string
  /** The module's replaceable files; the section is left out without any. */
  files: ModuleUiFileState[]
  /** Reads the modules again after a change. */
  onReload: () => Promise<void>
}

export const ModuleFilesSection = overridable('ModuleFilesSection', function ModuleFilesSection({ moduleId, files, onReload }: ModuleFilesSectionProps) {
  const model = useModuleFiles(moduleId, onReload)

  if (files.length === 0) return null

  return (
    <div className="mod-sheet-section">
      <div className="mod-sheet-section-title">固件与文件</div>
      <div className="kv-list">
        {files.map(fileState => (
          <ModuleFileRow
            key={fileState.key}
            file={fileState}
            uploading={model.uploadingKey === fileState.key}
            busy={model.busy}
            onReplace={picked => void model.replace(fileState, picked)}
            onRestore={() => model.restore(fileState)}
          />
        ))}
      </div>
    </div>
  )
})
