/** Source picker Dialog when a market module is offered by several sources. */
import type { MarketModule, MarketModuleSourceOffer } from '../../../shared/types.ts'
import { Button, Dialog, IconChevronDown, Menu } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { normalizeChineseParens } from './moduleHelpers.tsx'
import { useSourcePicker } from './useSourcePicker.ts'

export interface SourceOfferOptionProps {
  offer: MarketModuleSourceOffer
  /** Whether this source is chosen. */
  checked: boolean
  /** Whether the installed module came from this source. */
  current: boolean
  onChoose: () => void
}

export const SourceOfferOption = overridable('SourceOfferOption', function SourceOfferOption({ offer, checked, current, onChoose }: SourceOfferOptionProps) {
  return (
    <label className={`mod-picker-item ${checked ? 'selected' : ''}`.trim()}>
      <input
        type="radio"
        name="module-source-picker"
        checked={checked}
        onChange={onChoose}
      />
      <div className="mod-picker-main">
        <div className="mod-row-title-line">
          <span className="mod-row-name">{normalizeChineseParens(offer.sourceName)}</span>
          {offer.builtin && <span className="mod-row-ver">内置</span>}
          {current && <span className="mod-row-ver">当前</span>}
        </div>
        <div className="mod-row-desc">
          最新 v{offer.latestVersion}，共 {offer.versions.length} 个版本
        </div>
      </div>
      <span className="mod-row-ver mono">v{offer.latestVersion}</span>
    </label>
  )
})

export interface SourcePickerDialogProps {
  module: MarketModule
  onClose: () => void
  /** Installs the module from the chosen source and version. */
  onInstall: (sourceId: string, version: string) => Promise<void>
}

export const SourcePickerDialog = overridable('SourcePickerDialog', function SourcePickerDialog({ module, onClose, onInstall }: SourcePickerDialogProps) {
  const picker = useSourcePicker(module)
  const { activeOffer, version } = picker

  return (
    <Dialog
      title={`选择来源：${module.name}`}
      description={`当前有 ${module.sources.length} 个来源提供这个模块，请选择要使用的来源。`}
      size="md"
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={() => void onInstall(activeOffer.sourceId, version)}>
            {picker.actionLabel} v{version}
          </Button>
        </>
      )}
    >
      <div className="stack-16">
        <div className="mod-picker-list" role="radiogroup" aria-label="选择模块来源">
          {module.sources.map(offer => (
            <SourceOfferOption
              key={offer.sourceId}
              offer={offer}
              checked={offer.sourceId === activeOffer.sourceId}
              current={module.installed?.sourceId === offer.sourceId}
              onChoose={() => picker.chooseSource(offer.sourceId)}
            />
          ))}
        </div>

        {activeOffer.versions.length > 1 && (
          <div className="mod-switch-row">
            <span className="field-label">目标版本</span>
            <Menu
              items={picker.versionItems}
              trigger={({ toggle, ref }) => (
                <button ref={ref} type="button" className="btn" onClick={toggle}>
                  <span className="mono">v{version}</span>
                  <IconChevronDown size={14} />
                </button>
              )}
            />
          </div>
        )}
      </div>
    </Dialog>
  )
})
