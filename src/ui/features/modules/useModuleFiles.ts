/** State and operations of a module's files: replacing one by an upload and restoring the module's own. */
import { useState } from 'react'
import type { ModuleUiFileState } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { arrayBufferToBase64 } from './moduleHelpers.tsx'

export interface ModuleFilesModel {
  /** The key of the file being uploaded; null when none is. */
  uploadingKey: string | null
  busy: boolean
  /** Uploads `file` in place of the module's file. */
  replace: (fileState: ModuleUiFileState, file: File) => Promise<void>
  /** Puts the module's own file back. */
  restore: (fileState: ModuleUiFileState) => void
}

export function useModuleFiles(moduleId: string, onReload: () => Promise<void>): ModuleFilesModel {
  const { busy, run, toast } = useShell()
  const [uploadingKey, setUploadingKey] = useState<string | null>(null)

  const replace = async (fileState: ModuleUiFileState, file: File) => {
    setUploadingKey(fileState.key)
    try {
      const contentBase64 = arrayBufferToBase64(await file.arrayBuffer())
      await run(`已替换 ${fileState.label}`, async () => {
        await api.uploadModuleFile(moduleId, fileState.key, file.name, contentBase64)
        await onReload()
      })
    } catch (error) {
      toast((error as Error).message, true)
    } finally {
      setUploadingKey(null)
    }
  }

  const restore = (fileState: ModuleUiFileState) => {
    void run(`已恢复默认：${fileState.label}`, async () => {
      await api.restoreModuleFile(moduleId, fileState.key)
      await onReload()
    })
  }

  return { uploadingKey, busy, replace, restore }
}
