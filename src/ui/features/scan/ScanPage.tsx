/** Scan page: pending proposals, slot selection list, lock-aware scan action, live steps and last result. */
import { overridable } from '../../frontend/overridable.tsx'
import { ProposalSection } from './ProposalSection.tsx'
import { ScanAction } from './ScanAction.tsx'
import { ScanResultSection } from './ScanResultSection.tsx'
import { ScanSlotSection } from './ScanSlotSection.tsx'
import { useScanPage } from './useScanPage.ts'

export interface ScanHeaderProps {
  /** The line under the title: 正在扫描… or the number of proposals. */
  sub?: string
}

export const ScanHeader = overridable('ScanHeader', function ScanHeader({ sub }: ScanHeaderProps) {
  return (
    <div className="page-header scan-page-header">
      <div className="page-title-group">
        <h1 className="page-title">扫描</h1>
        {sub && <span className="page-sub">{sub}</span>}
      </div>
    </div>
  )
})

export const ScanPage = overridable('ScanPage', function ScanPage() {
  const page = useScanPage()

  return (
    <div className="stack-20">
      <ScanHeader sub={page.sub} />

      <ProposalSection proposals={page.proposals} />

      <ScanSlotSection
        slots={page.slots}
        onToggleSlot={page.toggleSlot}
        onOpenModules={page.openModules}
        action={(
          <ScanAction
            running={page.running}
            busy={page.busy}
            canStart={page.canStart}
            blockedReason={page.blockedReason}
            firmwareMissing={page.firmwareMissing}
            onStart={page.start}
            onCancel={page.cancel}
          />
        )}
      />

      <ScanResultSection scan={page.scan} />
    </div>
  )
})
