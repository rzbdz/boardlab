/** Modules page: 已安装 / 模块市场 / 来源 kept in the address, the module sheet and the dialogs. Layout only; see useModulesPage. */
import { overridable } from '../../frontend/overridable.tsx'
import { InstalledGrid } from './InstalledGrid.tsx'
import { LocalInstallDialog } from './LocalInstallDialog.tsx'
import { MarketList } from './MarketList.tsx'
import { ModulesActions, ModulesHeader, ModulesTabs } from './ModulesHeader.tsx'
import { ModuleSheet } from './ModuleSheet.tsx'
import { SourceFormDialog } from './SourceFormDialog.tsx'
import { SourcePickerDialog } from './SourcePickerDialog.tsx'
import { SourcesList } from './SourcesList.tsx'
import { useModulesPage } from './useModulesPage.ts'

export const ModulesPage = overridable('ModulesPage', function ModulesPage() {
  const page = useModulesPage()
  return (
    <div>
      <ModulesHeader enabledCount={page.enabledCount}>
        <ModulesActions
          tab={page.tab}
          busy={page.busy}
          pendingUpdates={page.pendingUpdates.length}
          onSync={page.syncAll}
          onAddSource={page.addSource}
          onUpdateAll={page.updateAll}
          onIgnoreAll={page.ignoreAllUpdates}
          onLocalInstall={page.openLocalInstall}
        />
      </ModulesHeader>

      <ModulesTabs tabs={page.tabs} value={page.tab} onChange={page.setTab} />

      {page.tab === 'installed' && (
        <InstalledGrid
          modules={page.modules}
          market={page.market}
          updateById={page.updateById}
          onSelect={page.openModule}
          onOpenMarket={() => page.setTab('market')}
          onOpenLocal={page.openLocalInstall}
          onReload={page.reload}
        />
      )}

      {page.tab === 'market' && (
        <MarketList
          market={page.market}
          loading={page.marketLoading}
          onPickSource={page.pickSource}
          onOpenSources={() => page.setTab('sources')}
          onReload={page.reload}
        />
      )}

      {page.tab === 'sources' && (
        <SourcesList
          sources={page.sources}
          onAdd={page.addSource}
          onEdit={page.editSource}
          onReload={page.reload}
        />
      )}

      {page.sheet && (
        <ModuleSheet
          module={page.sheet.module}
          updateOffer={page.sheet.updateOffer}
          updateIgnored={page.sheet.updateIgnored}
          onClose={page.closeModule}
          onReload={page.reload}
        />
      )}

      {page.localInstallOpen && (
        <LocalInstallDialog onClose={page.closeLocalInstall} onInstalled={page.localInstalled} />
      )}

      {page.editingSource && (
        <SourceFormDialog
          source={page.editingSource === 'new' ? null : page.editingSource}
          onClose={page.closeSourceForm}
          onSaved={page.sourceSaved}
        />
      )}

      {page.pickerModule && (
        <SourcePickerDialog
          module={page.pickerModule}
          onClose={page.closePicker}
          onInstall={page.installFromPicker}
        />
      )}
    </div>
  )
})
