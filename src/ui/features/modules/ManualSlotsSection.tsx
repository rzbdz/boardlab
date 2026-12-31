/** Manual slot editor inside ModuleSheet for control modules that do not auto-discover slots. */
import { useState, type FormEvent } from 'react'
import type { Slot } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, Field } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

const BLANK_SLOT = { slot: '', label: '', resetScript: '', fastbootScript: '' }

export const ManualSlotsSection = overridable('ManualSlotsSection', function ManualSlotsSection({ moduleId, enabled }: { moduleId: string, enabled: boolean }) {
  const { state, busy, run, confirm } = useShell()
  const [form, setForm] = useState(BLANK_SLOT)
  const [editing, setEditing] = useState<number | null>(null)

  if (!enabled) {
    return (
      <div className="mod-sheet-section">
        <div className="mod-sheet-section-title">手动槽位</div>
        <p className="field-hint">模块已停用，启用后可管理手动槽位并恢复对应槽位与板子显示。</p>
      </div>
    )
  }

  const ownedSlots = state.slots.filter(slot => slot.module === moduleId)
  const boardIn = (slotNum: number) => state.boards.find(board => board.slot === slotNum)
  const slotNumber = Number(form.slot)
  const clash = editing === null && form.slot !== '' && state.slots.find(s => s.slot === slotNumber)

  const startEdit = (slot: Slot) => {
    setEditing(slot.slot)
    setForm({
      slot: String(slot.slot),
      label: slot.label ?? '',
      resetScript: slot.config.resetScript ?? '',
      fastbootScript: slot.config.fastbootScript ?? '',
    })
  }

  const resetForm = () => {
    setEditing(null)
    setForm(BLANK_SLOT)
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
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
      resetForm()
    })
  }

  return (
    <div className="mod-sheet-section">
      <div className="mod-sheet-section-title">手动槽位</div>
      <p className="field-hint">
        手动添加由该控制模块驱动的槽位。脚本可读取 BOARDS_SLOT、BOARDS_ACTION 和 BOARDS_BOARD。
      </p>

      {ownedSlots.length > 0 && (
        <div className="kv-list">
          {ownedSlots.map(slot => {
            const board = boardIn(slot.slot)
            const cap = slot.canFastboot ? '复位、fastboot' : '只能复位'
            return (
              <div key={slot.slot} className="mod-slot-item">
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
                  <Button disabled={busy} onClick={() => startEdit(slot)}>编辑</Button>
                  <Button
                    disabled={busy || Boolean(board)}
                    title={board ? '槽位上还有板子' : undefined}
                    onClick={() => confirm({
                      title: `删除槽位 ${slot.slot}`,
                      body: '删除后该槽位的配置会一并移除。',
                      action: '删除',
                      danger: true,
                      toastLabel: `已删除槽位 ${slot.slot}`,
                      run: async () => {
                        await api.removeSlot(slot.slot)
                        if (editing === slot.slot) resetForm()
                      },
                    })}
                  >
                    删除
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <form className="mod-slot-form" onSubmit={handleSubmit}>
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
              onChange={event => setForm({ ...form, slot: event.target.value })}
            />
          </Field>
          <Field label="名称" htmlFor="slot-label">
            <input
              id="slot-label"
              className="input"
              maxLength={60}
              placeholder="米家插座，工位 3"
              value={form.label}
              onChange={event => setForm({ ...form, label: event.target.value })}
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
            onChange={event => setForm({ ...form, resetScript: event.target.value })}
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
            onChange={event => setForm({ ...form, fastbootScript: event.target.value })}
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
          {editing !== null && <Button onClick={resetForm}>取消</Button>}
        </div>
      </form>
    </div>
  )
})
