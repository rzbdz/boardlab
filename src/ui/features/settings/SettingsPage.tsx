/** Platform settings page: workbench frontends, BoardLab version and update channel, module source sync. Layout only. */
import { overridable } from '../../frontend/overridable.tsx'
import { BoardlabUpdateSection } from './BoardlabUpdateSection.tsx'
import { FrontendSection } from './FrontendSection.tsx'
import { ModuleSyncSection } from './ModuleSyncSection.tsx'
import { useBoardlabUpdate } from './useBoardlabUpdate.ts'
import { useFrontends } from './useFrontends.ts'
import { useModuleSync } from './useModuleSync.ts'

export const SettingsHeader = overridable('SettingsHeader', function SettingsHeader() {
  return (
    <div className="page-header">
      <div className="page-title-group">
        <h1 className="page-title">设置</h1>
        <span className="page-sub">版本更新与同步策略</span>
      </div>
    </div>
  )
})

export const SettingsPage = overridable('SettingsPage', function SettingsPage() {
  const frontends = useFrontends()
  const update = useBoardlabUpdate()
  const sync = useModuleSync()

  return (
    <div className="settings-page stack-20">
      <SettingsHeader />
      {frontends && <FrontendSection frontends={frontends} />}
      <BoardlabUpdateSection update={update} />
      <ModuleSyncSection sync={sync} />
    </div>
  )
})
