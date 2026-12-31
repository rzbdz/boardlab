/** The scan page's slot selection: the list of slots with a checkbox each, or what to do when there are none. */
import type { ReactNode } from 'react'
import { Button, EmptyState, GroupedList, IconCheck, Panel, Row, SlotGlyph } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ScanSlotItem } from './useScanPage.ts'

export interface ScanSlotRowProps {
  item: ScanSlotItem
  /** Chooses or unchooses the slot; the page ignores it while `item.disabled`. */
  onToggle: () => void
}

export interface ScanSlotsEmptyProps {
  /** Goes to 模块, where slots come from. */
  onOpenModules: () => void
}

export interface ScanSlotSectionProps {
  /** Every slot by number (`useScanPage().slots`). */
  slots: ScanSlotItem[]
  onToggleSlot: (slot: number) => void
  onOpenModules: () => void
  /** What goes under the list: the built-in page passes `ScanAction`. */
  action?: ReactNode
}

/** A slot as a checkbox row: the slot glyph, the board or 空着, what is known about it, and the check. */
export const ScanSlotRow = overridable('ScanSlotRow', function ScanSlotRow({ item, onToggle }: ScanSlotRowProps) {
  const { slot, board, checked, disabled } = item
  return (
    <Row
      className={`scan-slot-row ${!board ? 'is-empty' : ''} ${disabled ? 'is-disabled' : ''}`.trim()}
      interactive={!disabled}
      role="checkbox"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      data-slot={slot.slot}
      onActivate={disabled ? undefined : onToggle}
    >
      <SlotGlyph label={slot.slot} tone={item.tone} />
      <div className="scan-row-main">
        <div className="scan-row-title">{item.title}</div>
        <div className="scan-row-meta">{item.meta}</div>
      </div>
      <span
        className={`scan-check ${checked ? 'is-checked' : ''} ${disabled ? 'is-disabled' : ''}`.trim()}
        aria-hidden="true"
      >
        {checked && <IconCheck size={13} />}
      </span>
    </Row>
  )
})

export const ScanSlotsEmpty = overridable('ScanSlotsEmpty', function ScanSlotsEmpty({ onOpenModules }: ScanSlotsEmptyProps) {
  return (
    <Panel>
      <EmptyState
        title="还没有槽位"
        description="请先到「模块」启用并配置带板子插槽功能的模块。"
        action={<Button variant="primary" onClick={onOpenModules}>去模块</Button>}
      />
    </Panel>
  )
})

export const ScanSlotSection = overridable('ScanSlotSection', function ScanSlotSection({ slots, onToggleSlot, onOpenModules, action }: ScanSlotSectionProps) {
  return (
    <section>
      <div className="section-label">选择槽位</div>
      {slots.length === 0 ? (
        <ScanSlotsEmpty onOpenModules={onOpenModules} />
      ) : (
        <Panel>
          <GroupedList>
            {slots.map(item => (
              <ScanSlotRow key={item.slot.slot} item={item} onToggle={() => onToggleSlot(item.slot.slot)} />
            ))}
          </GroupedList>
          {action}
        </Panel>
      )}
    </section>
  )
})
