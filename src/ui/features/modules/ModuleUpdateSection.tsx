/** The update offer of the module sheet with 更新 / 忽略 / 恢复提醒, and 重新加载. */
import type { MarketModuleSourceOffer } from '../../../shared/types.ts'
import { Button } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface ModuleUpdateSectionProps {
  /** The update the module's source offers; null without one. */
  updateOffer: MarketModuleSourceOffer | null
  /** Whether the person ignored that update. */
  updateIgnored: boolean
  busy: boolean
  onUpdate: () => void
  onIgnore: () => void
  /** 恢复提醒 for an ignored update. */
  onRestoreReminder: () => void
  /** 重新加载 the module's process. */
  onReloadModule: () => void
}

export const ModuleUpdateSection = overridable('ModuleUpdateSection', function ModuleUpdateSection(props: ModuleUpdateSectionProps) {
  const { updateOffer, updateIgnored, busy } = props
  return (
    <div className="mod-sheet-section">
      {updateOffer && updateIgnored && (
        <p className="field-hint">已忽略 v{updateOffer.latestVersion} 更新，有更高版本时将自动重新提醒。</p>
      )}
      <div className="sheet-actions">
        {updateOffer && (
          <>
            <Button
              variant={updateIgnored ? 'secondary' : 'primary'}
              disabled={busy}
              onClick={props.onUpdate}
            >
              {updateIgnored ? `仍要更新到 v${updateOffer.latestVersion}` : `更新到 v${updateOffer.latestVersion}`}
            </Button>
            {updateIgnored ? (
              <Button disabled={busy} onClick={props.onRestoreReminder}>
                恢复提醒
              </Button>
            ) : (
              <Button disabled={busy} onClick={props.onIgnore}>
                忽略此次更新
              </Button>
            )}
          </>
        )}
        <Button disabled={busy} onClick={props.onReloadModule}>
          重新加载
        </Button>
      </div>
    </div>
  )
})
