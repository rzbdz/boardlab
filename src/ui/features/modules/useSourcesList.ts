/** State and operations of the sources list: each row's labels, and enabling, syncing and removing a source. */
import type { ModuleSource } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { formatFriendlyDateTime } from '../../components/index.ts'
import { middleTruncate, normalizeChineseParens } from './moduleHelpers.tsx'

export interface ModuleSourceView {
  source: ModuleSource
  /** The name with Chinese parentheses. */
  name: string
  /** The address, shortened in the middle. */
  address: string
  /** The last error, when the last sync was, or 还没同步. */
  syncLabel: string
}

/** A row's view of `source`. */
export function moduleSourceView(source: ModuleSource): ModuleSourceView {
  const syncLabel = source.lastError
    ? source.lastError
    : source.lastSyncAt
      ? `${formatFriendlyDateTime(source.lastSyncAt)} 同步`
      : '还没同步'
  return { source, name: normalizeChineseParens(source.name), address: middleTruncate(source.url, 52), syncLabel }
}

export interface SourcesListModel {
  rows: ModuleSourceView[]
  busy: boolean
  /** Enables or disables a source. */
  toggle: (row: ModuleSourceView, enabled: boolean) => void
  sync: (source: ModuleSource) => void
  /** Asks for confirmation, then deletes the source. */
  remove: (source: ModuleSource) => void
}

export function useSourcesList(sources: ModuleSource[], onReload: () => Promise<void>): SourcesListModel {
  const { busy, run, confirm } = useShell()
  return {
    rows: sources.map(moduleSourceView),
    busy,
    toggle: ({ source, name }, enabled) => {
      void run(enabled ? `已启用 ${name}` : `已停用 ${name}`, async () => {
        await api.saveModuleSource({
          id: source.id,
          name: source.name,
          url: source.url,
          enabled,
        })
        await onReload()
      })
    },
    sync: source => {
      void run(`已同步 ${source.name}`, async () => {
        await api.syncModuleSources(source.id)
        await onReload()
      })
    },
    remove: source => {
      confirm({
        title: `删除来源「${source.name}」`,
        body: '删除后该来源的索引缓存会被清除，已安装的模块不受影响。',
        action: '删除',
        danger: true,
        toastLabel: `已删除 ${source.name}`,
        run: async () => {
          await api.removeModuleSource(source.id)
          await onReload()
        },
      })
    },
  }
}
