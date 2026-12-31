/** State and operations of the manual slot editor: the slots a control module drives, and the form to add or edit one. */
import { useState } from 'react'
import type { Board, Slot } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'

/** The manual slot form as typed. */
export interface ManualSlotFormValues {
  /** The slot number, as typed. */
  slot: string
  label: string
  resetScript: string
  /** Empty for a slot that can only be reset. */
  fastbootScript: string
}

const BLANK_SLOT: ManualSlotFormValues = { slot: '', label: '', resetScript: '', fastbootScript: '' }

/** A slot the module drives, with the board in it. */
export interface ManualSlotView {
  slot: Slot
  board: Board | null
}

export interface ManualSlotsModel {
  slots: ManualSlotView[]
  form: ManualSlotFormValues
  /** Changes some fields of the form. */
  setForm: (patch: Partial<ManualSlotFormValues>) => void
  /** The number of the slot being edited; null while adding one. */
  editing: number | null
  /** While adding: the existing slot that has the number typed; null when there is none. */
  clash: Slot | null
  busy: boolean
  /** Fills the form with `slot` to edit it. */
  startEdit: (slot: Slot) => void
  /** Empties the form and goes back to adding a slot. */
  cancelEdit: () => void
  /** Adds or saves the slot in the form, unless it is incomplete or clashes. */
  submit: () => void
  /** Asks for confirmation, then deletes the slot. */
  remove: (slot: Slot) => void
}

export function useManualSlots(moduleId: string): ManualSlotsModel {
  const { state, busy, run, confirm } = useShell()
  const [form, setFormValues] = useState(BLANK_SLOT)
  const [editing, setEditing] = useState<number | null>(null)

  const slotNumber = Number(form.slot)
  const clash = editing === null && form.slot !== '' ? state.slots.find(s => s.slot === slotNumber) ?? null : null

  const cancelEdit = () => {
    setEditing(null)
    setFormValues(BLANK_SLOT)
  }

  return {
    slots: state.slots
      .filter(slot => slot.module === moduleId)
      .map(slot => ({ slot, board: state.boards.find(board => board.slot === slot.slot) ?? null })),
    form,
    setForm: patch => setFormValues({ ...form, ...patch }),
    editing,
    clash,
    busy,
    startEdit: slot => {
      setEditing(slot.slot)
      setFormValues({
        slot: String(slot.slot),
        label: slot.label ?? '',
        resetScript: slot.config.resetScript ?? '',
        fastbootScript: slot.config.fastbootScript ?? '',
      })
    },
    cancelEdit,
    submit: () => {
      if (clash || !form.slot || !form.resetScript.trim()) return
      const config: Record<string, string> = { resetScript: form.resetScript }
      if (form.fastbootScript.trim()) config.fastbootScript = form.fastbootScript
      void run(editing === null ? `已添加槽位 ${slotNumber}` : `已保存槽位 ${editing}`, async () => {
        await api.saveSlot({
          slot: slotNumber,
          module: moduleId,
          label: form.label,
          config,
        })
        cancelEdit()
      })
    },
    remove: slot => confirm({
      title: `删除槽位 ${slot.slot}`,
      body: '删除后该槽位的配置会一并移除。',
      action: '删除',
      danger: true,
      toastLabel: `已删除槽位 ${slot.slot}`,
      run: async () => {
        await api.removeSlot(slot.slot)
        if (editing === slot.slot) cancelEdit()
      },
    }),
  }
}
