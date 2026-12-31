/** State and operations of the local install dialog: the path and mode, 检查 and 安装. */
import { useState } from 'react'
import type { LocalModulePreview } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import type { KvItem } from '../../components/index.ts'

/** 链接 keeps a symlink to the directory; 复制 copies a directory or a .tgz into boardd's directory. */
export type LocalInstallMode = 'link' | 'copy'

/** The rows that describe an inspected module before it is installed. */
export function localPreviewItems(preview: LocalModulePreview): KvItem[] {
  return [
    { label: '名称', value: preview.manifest.name },
    { label: '版本', value: `v${preview.manifest.version}`, mono: true },
    { label: '说明', value: preview.manifest.description || '暂无说明' },
    {
      label: '提供能力',
      value: preview.manifest.contracts.length > 0
        ? preview.manifest.contracts.join('、')
        : preview.manifest.category,
      mono: preview.manifest.contracts.length > 0,
    },
    ...(preview.alreadyInstalled
      ? [{ label: '提示', value: '已安装同名模块，继续安装将覆盖当前版本。', problem: true }]
      : []),
  ]
}

export interface LocalInstallModel {
  mode: LocalInstallMode
  setMode: (mode: LocalInstallMode) => void
  path: string
  setPath: (path: string) => void
  /** The module found at the path by 检查; null before or after a change. */
  preview: LocalModulePreview | null
  /** The rows describing `preview`; empty without one. */
  previewItems: KvItem[]
  checking: boolean
  /** What went wrong, shown under the fields; null when nothing did. */
  error: string | null
  busy: boolean
  /** 检查: reads the module's manifest at the path. */
  inspect: () => Promise<void>
  /** 安装 from the path. */
  install: () => Promise<void>
}

export function useLocalInstall(onInstalled: () => Promise<void>): LocalInstallModel {
  const { busy, run } = useShell()
  const [mode, setModeValue] = useState<LocalInstallMode>('link')
  const [path, setPathValue] = useState('')
  const [preview, setPreview] = useState<LocalModulePreview | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inspect = async () => {
    const trimmed = path.trim()
    if (!trimmed) {
      setError('请先填写本机模块路径。')
      return
    }
    setChecking(true)
    setError(null)
    setPreview(null)
    try {
      setPreview(await api.inspectLocalModule(trimmed))
    } catch (err) {
      setError((err as Error).message || '无法读取该路径下的模块清单，请确认目录和 manifest.json 是否存在。')
    } finally {
      setChecking(false)
    }
  }

  const install = async () => {
    const trimmed = path.trim()
    if (!trimmed) {
      setError('请先填写本机模块路径。')
      return
    }
    setError(null)
    const modName = preview?.manifest.name ?? '本地模块'
    const ok = await run(`已安装 ${modName}`, async () => {
      try {
        await api.installModule({ localPath: trimmed, mode })
        await onInstalled()
      } catch (err) {
        setError((err as Error).message || '安装失败，请检查路径权限或模块清单。')
        throw err
      }
    })
    if (ok) setError(null)
  }

  return {
    mode,
    setMode: next => {
      setModeValue(next)
      setError(null)
    },
    path,
    setPath: next => {
      setPathValue(next)
      setPreview(null)
      setError(null)
    },
    preview,
    previewItems: preview ? localPreviewItems(preview) : [],
    checking,
    error,
    busy,
    inspect,
    install,
  }
}
