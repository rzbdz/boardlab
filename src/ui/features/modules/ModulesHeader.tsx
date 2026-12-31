/** The head of the modules page: title, the actions of the tab on screen, and the tabs. */
import type { ReactNode } from 'react'
import { Button, IconRefresh, Segmented, type SegmentedOption } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ModulesTab } from './useModulesPage.ts'

export interface ModulesHeaderProps {
  /** How many installed modules are enabled; null while the list cannot be read. */
  enabledCount: number | null
  /** The actions on the right, `ModulesActions` on BoardLab's page. */
  children?: ReactNode
}

export const ModulesHeader = overridable('ModulesHeader', function ModulesHeader({ enabledCount, children }: ModulesHeaderProps) {
  return (
    <div className="page-header">
      <div className="page-title-group">
        <h1 className="page-title">模块</h1>
        {enabledCount !== null && <span className="page-sub">{enabledCount} 个已启用</span>}
      </div>
      {children}
    </div>
  )
})

export interface ModulesActionsProps {
  /** The tab on screen: 来源 has its own actions. */
  tab: ModulesTab
  busy: boolean
  /** How many module updates are pending and not ignored. */
  pendingUpdates: number
  /** 同步: reads every source again. */
  onSync: () => void
  onAddSource: () => void
  onUpdateAll: () => void
  onIgnoreAll: () => void
  /** Opens 本地安装. */
  onLocalInstall: () => void
}

export const ModulesActions = overridable('ModulesActions', function ModulesActions(props: ModulesActionsProps) {
  const { busy, pendingUpdates } = props
  return (
    <div className="mod-head-actions">
      {props.tab === 'sources' ? (
        <>
          <Button disabled={busy} onClick={props.onSync}>
            同步全部
          </Button>
          <Button variant="primary" disabled={busy} onClick={props.onAddSource}>
            添加来源
          </Button>
        </>
      ) : (
        <>
          {pendingUpdates > 1 && (
            <Button variant="primary" disabled={busy} onClick={props.onUpdateAll}>
              全部更新（{pendingUpdates}）
            </Button>
          )}
          {pendingUpdates > 0 && (
            <Button disabled={busy} onClick={props.onIgnoreAll}>
              忽略本次所有更新
            </Button>
          )}
          <Button disabled={busy} onClick={props.onSync}>
            <IconRefresh size={14} />
            同步
          </Button>
          <Button disabled={busy} onClick={props.onLocalInstall}>
            本地安装
          </Button>
        </>
      )}
    </div>
  )
})

export interface ModulesTabsProps {
  /** The tabs with their labels and counts. */
  tabs: Array<SegmentedOption<ModulesTab>>
  value: ModulesTab
  onChange: (tab: ModulesTab) => void
}

export const ModulesTabs = overridable('ModulesTabs', function ModulesTabs({ tabs, value, onChange }: ModulesTabsProps) {
  return (
    <div className="mod-tabs-bar">
      <Segmented label="模块视图" options={tabs} value={value} onChange={onChange} />
    </div>
  )
})
