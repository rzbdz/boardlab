/** The form of the manual slot editor: number, name, reset and fastboot scripts. */
import type { Slot } from '../../../shared/types.ts'
import { Button, Field } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ManualSlotFormValues } from './useManualSlots.ts'

export interface ManualSlotFormProps {
  /** The module the slot belongs to. */
  moduleId: string
  values: ManualSlotFormValues
  onChange: (patch: Partial<ManualSlotFormValues>) => void
  /** The number of the slot being edited; null while adding one. */
  editing: number | null
  /** While adding: the existing slot that has the number typed; null when there is none. */
  clash: Slot | null
  busy: boolean
  /** 添加槽位 or 保存槽位. */
  onSubmit: () => void
  /** 取消 while editing. */
  onCancel: () => void
}

export const ManualSlotForm = overridable('ManualSlotForm', function ManualSlotForm(props: ManualSlotFormProps) {
  const { moduleId, values: form, onChange, editing, clash, busy } = props
  const slotNumber = Number(form.slot)
  return (
    <form
      className="mod-slot-form"
      onSubmit={event => {
        event.preventDefault()
        props.onSubmit()
      }}
    >
      <div className="mod-form-row-2">
        <Field label="槽位号" htmlFor="slot-num">
          <input
            id="slot-num"
            className="input mono"
            type="number"
            min={0}
            max={9999}
            step={1}
            required
            value={form.slot}
            disabled={editing !== null}
            onChange={event => onChange({ slot: event.target.value })}
          />
        </Field>
        <Field label="名称" htmlFor="slot-label">
          <input
            id="slot-label"
            className="input"
            maxLength={60}
            placeholder="米家插座，工位 3"
            value={form.label}
            onChange={event => onChange({ label: event.target.value })}
          />
        </Field>
      </div>

      <Field label="复位脚本" htmlFor="slot-reset-script">
        <textarea
          id="slot-reset-script"
          className="textarea mono"
          required
          rows={4}
          spellCheck={false}
          placeholder={'#!/bin/bash\n# 断电 3 秒再上电'}
          value={form.resetScript}
          onChange={event => onChange({ resetScript: event.target.value })}
        />
      </Field>

      <Field label="fastboot 脚本" htmlFor="slot-fastboot-script" hint="留空表示这个槽位只能复位">
        <textarea
          id="slot-fastboot-script"
          className="textarea mono"
          rows={3}
          spellCheck={false}
          placeholder="可选"
          value={form.fastbootScript}
          onChange={event => onChange({ fastbootScript: event.target.value })}
        />
      </Field>

      {clash && (
        <p className="mod-inline-error">
          槽位 {slotNumber} 已存在{clash.module !== moduleId ? `（属于模块 ${clash.module}）` : '，可点击它的「编辑」修改'}。
        </p>
      )}

      <div className="sheet-actions">
        <Button type="submit" variant="primary" disabled={busy || Boolean(clash)}>
          {editing === null ? '添加槽位' : `保存槽位 ${editing}`}
        </Button>
        {editing !== null && <Button onClick={props.onCancel}>取消</Button>}
      </div>
    </form>
  )
})
