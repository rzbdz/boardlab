/** Custom script slots management used inside the custom-slots module detail view. */
import { useState } from 'react'
import type { Slot } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'

const BLANK_SLOT = { slot: '', label: '', resetScript: '', fastbootScript: '' }

export function ScriptSlots() {
  const { state, run, confirm } = useShell()
  const [form, setForm] = useState(BLANK_SLOT)
  const [editing, setEditing] = useState<number | null>(null)
  const scripted = state.slots.filter(slot => slot.kind === 'script')
  const boardIn = (slot: number) => state.boards.find(board => board.slot === slot)
  const number = Number(form.slot)
  const clash = editing === null && form.slot !== '' && state.slots.find(slot => slot.slot === number)

  const edit = (slot: Slot) => {
    setEditing(slot.slot)
    setForm({ slot: String(slot.slot), label: slot.label ?? '', resetScript: slot.resetScript ?? '', fastbootScript: slot.fastbootScript ?? '' })
  }
  const reset = () => { setEditing(null); setForm(BLANK_SLOT) }

  return (
    <section className="panel">
      <header className="panel-head"><h3>自定义槽位</h3></header>
      <p className="muted" style={{ marginBottom: 12 }}>
        控制器以外的板子可用脚本复位（如智能插座断电重上电）。脚本可读取 <code>BOARDS_SLOT</code>、<code>BOARDS_ACTION</code> 和 <code>BOARDS_BOARD</code>。
      </p>
      {scripted.length > 0 && (
        <ul className="images script-slots">
          {scripted.map(slot => (
            <li key={slot.slot}>
              <span className="slot-tag">槽位 {slot.slot}</span>
              <div className="grow">
                <b>{slot.label ?? '自定义槽位'}</b>
                <small>{slot.canFastboot ? '复位 · fastboot' : '只能复位'}{boardIn(slot.slot) ? ` · ${boardIn(slot.slot)!.name}` : ''}</small>
              </div>
              <button type="button" onClick={() => edit(slot)}>编辑</button>
              <button
                type="button"
                disabled={!!boardIn(slot.slot)}
                title={boardIn(slot.slot) ? '槽位上还有板子' : undefined}
                onClick={() => confirm({
                  title: `删除槽位 ${slot.slot}`,
                  body: '脚本会一起删除。',
                  action: '删除',
                  danger: true,
                  toastLabel: '已删除槽位',
                  run: async () => { await api.removeScriptSlot(slot.slot); if (editing === slot.slot) reset() },
                })}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="form-grid image-form"
        onSubmit={event => {
          event.preventDefault()
          void run(editing === null ? '已添加槽位' : '已保存', async () => {
            await api.saveScriptSlot({ slot: number, label: form.label, resetScript: form.resetScript, fastbootScript: form.fastbootScript })
            reset()
          })
        }}
      >
        <label>槽位号<input type="number" min={0} max={9999} step={1} required value={form.slot} disabled={editing !== null} onChange={e => setForm({ ...form, slot: e.target.value })} /></label>
        <label>名称<input value={form.label} maxLength={60} placeholder="米家插座 · 工位 3" onChange={e => setForm({ ...form, label: e.target.value })} /></label>
        <label className="span">复位脚本
          <textarea required rows={5} spellCheck={false} value={form.resetScript} onChange={e => setForm({ ...form, resetScript: e.target.value })} placeholder={'#!/bin/bash\n# 断电 3 秒再上电'} />
        </label>
        <label className="span">fastboot 脚本
          <textarea rows={3} spellCheck={false} value={form.fastbootScript} onChange={e => setForm({ ...form, fastbootScript: e.target.value })} placeholder="留空表示这个槽位只能复位" />
        </label>
        <div className="actions span">
          <button type="submit" className="primary" disabled={!!clash}>{editing === null ? '添加槽位' : `保存槽位 ${editing}`}</button>
          {editing !== null && <button type="button" onClick={reset}>取消</button>}
          {clash && <span className="warn-text">槽位 {number} 已存在{clash.kind === 'ha' ? '（属于 Home Assistant 控制器）' : '，点它的「编辑」修改'}</span>}
        </div>
      </form>
    </section>
  )
}
