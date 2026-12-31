/** Right inset Sheet for a module: status, settings, actions, files, manual slots, updates, details and uninstall. */
import type { MarketModuleSourceOffer, ModuleInfo } from '../../../shared/types.ts'
import { Button, Disclosure, KvList, Sheet, type KvItem } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { ManualSlotsSection } from './ManualSlotsSection.tsx'
import { ModuleConfigSection } from './ModuleConfigSection.tsx'
import { ModuleFilesSection } from './ModuleFilesSection.tsx'
import { ModuleRunError } from './ModuleRunError.tsx'
import { ModuleUpdateSection } from './ModuleUpdateSection.tsx'
import { useModuleSheet } from './useModuleSheet.ts'

export interface ModuleSheetSummaryProps {
  module: ModuleInfo
}

/** The module's description and, while it is not running, why. */
export const ModuleSheetSummary = overridable('ModuleSheetSummary', function ModuleSheetSummary({ module }: ModuleSheetSummaryProps) {
  return (
    <>
      {module.manifest.description && <p className="field-hint">{module.manifest.description}</p>}
      {module.status === 'error' && module.error && <ModuleRunError error={module.error} />}
    </>
  )
})

export interface ModuleDetailsProps {
  /** Id, version, contracts, process, directory and source. */
  items: KvItem[]
}

export const ModuleDetails = overridable('ModuleDetails', function ModuleDetails({ items }: ModuleDetailsProps) {
  return (
    <Disclosure summary="详细信息">
      <KvList items={items} />
    </Disclosure>
  )
})

export interface ModuleDangerZoneProps {
  busy: boolean
  /** Asks for confirmation, then uninstalls the module. */
  onUninstall: () => void
}

export const ModuleDangerZone = overridable('ModuleDangerZone', function ModuleDangerZone({ busy, onUninstall }: ModuleDangerZoneProps) {
  return (
    <div className="mod-danger-zone">
      <Button variant="danger" disabled={busy} onClick={onUninstall}>
        卸载
      </Button>
    </div>
  )
})

export interface ModuleSheetProps {
  module: ModuleInfo
  /** The update the module's source offers; null without one. */
  updateOffer: MarketModuleSourceOffer | null
  /** Whether the person ignored that update. */
  updateIgnored?: boolean
  onClose: () => void
  /** Reads the modules again after a change. */
  onReload: () => Promise<void>
}

export const ModuleSheet = overridable('ModuleSheet', function ModuleSheet({
  module,
  updateOffer,
  updateIgnored = false,
  onClose,
  onReload,
}: ModuleSheetProps) {
  const sheet = useModuleSheet(module, { updateOffer, onClose, onReload })
  const m = module.manifest

  return (
    <Sheet title={m.name} subtitle={sheet.statusText} onClose={onClose}>
      <div className="stack-20">
        <ModuleSheetSummary module={module} />

        {sheet.manualSlots && (
          <ManualSlotsSection moduleId={m.id} enabled={module.enabled} />
        )}

        {sheet.hasConfig && (
          <ModuleConfigSection
            moduleId={m.id}
            title={sheet.configTitle}
            description={m.ui?.description}
            config={sheet.config}
            busy={sheet.busy}
          />
        )}

        <ModuleFilesSection moduleId={m.id} files={module.files ?? []} onReload={onReload} />

        <ModuleUpdateSection
          updateOffer={updateOffer}
          updateIgnored={updateIgnored}
          busy={sheet.busy}
          onUpdate={sheet.update}
          onIgnore={sheet.ignoreUpdate}
          onRestoreReminder={sheet.restoreUpdateReminder}
          onReloadModule={sheet.reloadModule}
        />

        <ModuleDetails items={sheet.detailItems} />

        <ModuleDangerZone busy={sheet.busy} onUninstall={sheet.uninstall} />
      </div>
    </Sheet>
  )
})
