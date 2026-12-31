/** Manual slot editor inside ModuleSheet for control modules that do not discover their slots. */
import type { Board, Slot } from '../../../shared/types.ts'
import { Button } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { ManualSlotForm } from './ManualSlotForm.tsx'
import { useManualSlots } from './useManualSlots.ts'

export const ManualSlotsDisabled = overridable('ManualSlotsDisabled', function ManualSlotsDisabled() {
  return (
    <div className="mod-sheet-section">
      <div className="mod-sheet-section-title">手动槽位</div>
      <p className="field-hint">模块已停用，启用后可管理手动槽位并恢复对应槽位与板子显示。</p>
    </div>
  )
})

export interface ManualSlotRowProps {
  slot: Slot
  /** The board in the slot; it has to go before the slot can be deleted. */
  board: Board | null
  busy: boolean
  onEdit: () => void
  /** Asks for confirmation, then deletes the slot. */
  onRemove: () => void
}

export const ManualSlotRow = overridable('ManualSlotRow', function ManualSlotRow({ slot, board, busy, onEdit, onRemove }: ManualSlotRowProps) {
  const cap = slot.canFastboot ? '复位、fastboot' : '只能复位'
  return (
    <div className="mod-slot-item">
      <div className="mod-slot-info">
        <div className="mod-slot-title">
          <span>槽位 {slot.slot}</span>
          {slot.label && <span className="mod-slot-label">{slot.label}</span>}
        </div>
        <div className="mod-slot-sub">
          {cap}{board ? `，${board.name}` : ''}
        </div>
      </div>
      <div className="mod-slot-actions">
        <Button disabled={busy} onClick={onEdit}>编辑</Button>
        <Button
          disabled={busy || Boolean(board)}
          title={board ? '槽位上还有板子' : undefined}
          onClick={onRemove}
        >
          删除
        </Button>
      </div>
    </div>
  )
})

export interface ManualSlotsSectionProps {
  moduleId: string
  /** Whether the module is enabled; slots are managed only then. */
  enabled: boolean
}

export const ManualSlotsSection = overridable('ManualSlotsSection', function ManualSlotsSection({ moduleId, enabled }: ManualSlotsSectionProps) {
  const slots = useManualSlots(moduleId)

  if (!enabled) return <ManualSlotsDisabled />

  return (
    <div className="mod-sheet-section">
      <div className="mod-sheet-section-title">手动槽位</div>
      <p className="field-hint">
        手动添加由该控制模块驱动的槽位。脚本可读取 BOARDS_SLOT、BOARDS_ACTION 和 BOARDS_BOARD。
      </p>

      {slots.slots.length > 0 && (
        <div className="kv-list">
          {slots.slots.map(({ slot, board }) => (
            <ManualSlotRow
              key={slot.slot}
              slot={slot}
              board={board}
              busy={slots.busy}
              onEdit={() => slots.startEdit(slot)}
              onRemove={() => slots.remove(slot)}
            />
          ))}
        </div>
      )}

      <ManualSlotForm
        moduleId={moduleId}
        values={slots.form}
        onChange={slots.setForm}
        editing={slots.editing}
        clash={slots.clash}
        busy={slots.busy}
        onSubmit={slots.submit}
        onCancel={slots.cancelEdit}
      />
    </div>
  )
})
