/** Platform settings page: module source scheduled auto-sync interval and toggle. */
import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { Button, Field, IconRefresh, KvList, Panel, Switch, formatFriendlyDateTime, type KvItem } from '../../components/index.ts'

export function SettingsPage() {
  const { state, busy, run } = useShell()
  const syncCfg = state.moduleSync

  const [enabled, setEnabled] = useState(syncCfg.enabled)
  const [minutesText, setMinutesText] = useState(String(syncCfg.intervalMinutes))

  useEffect(() => {
    setEnabled(syncCfg.enabled)
    setMinutesText(String(syncCfg.intervalMinutes))
  }, [syncCfg.enabled, syncCfg.intervalMinutes])

  const parsedMinutes = minutesText === '' ? NaN : Number(minutesText)
  const minutesValid = Number.isInteger(parsedMinutes) && parsedMinutes >= 1 && parsedMinutes <= 43200
  const dirty = enabled !== syncCfg.enabled || (enabled && parsedMinutes !== syncCfg.intervalMinutes)
  const canSave = dirty && !busy && (!enabled || minutesValid)

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!canSave) return
    const nextInterval = enabled ? parsedMinutes : syncCfg.intervalMinutes
    const toastMsg = enabled ? `已保存：每 ${nextInterval} 分钟自动同步` : '已关闭定时同步'
    void run(toastMsg, async () => {
      await api.configureModuleSync({
        enabled,
        ...(enabled ? { intervalMinutes: nextInterval } : {}),
      })
    })
  }

  const handleReset = () => {
    setEnabled(syncCfg.enabled)
    setMinutesText(String(syncCfg.intervalMinutes))
  }

  const statusItems: KvItem[] = [
    {
      label: '当前策略',
      value: syncCfg.enabled ? `每 ${syncCfg.intervalMinutes} 分钟自动同步` : '已关闭',
    },
    {
      label: '最近自动同步',
      value: syncCfg.lastAutoSyncAt
        ? `${formatFriendlyDateTime(syncCfg.lastAutoSyncAt)}${syncCfg.lastAutoSyncMessage ? ` · ${syncCfg.lastAutoSyncMessage}` : ''}`
        : '尚未触发',
      problem: syncCfg.lastAutoSyncOk === false,
    },
  ]

  return (
    <div className="settings-page">
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">设置</h1>
          <span className="page-sub">模块源同步策略</span>
        </div>
      </div>

      <Panel padded>
        <form className="stack-20" onSubmit={handleSubmit}>
          <div className="settings-card-head">
            <div className="settings-card-title-wrap">
              <h2 className="settings-card-title">模块源定时同步</h2>
              <p className="settings-card-sub">后台按设定间隔自动同步所有已启用的模块源。</p>
            </div>
            <Switch
              checked={enabled}
              disabled={busy}
              label="启用模块源定时同步"
              onChange={setEnabled}
            />
          </div>

          <Field
            label="同步间隔"
            htmlFor="settings-sync-minutes"
          >
            <div className="settings-minutes-row">
              <input
                id="settings-sync-minutes"
                className="input mono settings-minutes-input"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                disabled={busy || !enabled}
                value={minutesText}
                placeholder="10"
                onChange={event => {
                  const digitsOnly = event.target.value.replace(/\D/g, '')
                  setMinutesText(digitsOnly)
                }}
              />
              <span className="settings-minutes-unit">分钟</span>
            </div>
            {enabled && !minutesValid && (
              <span className="settings-error">请输入 1 到 43200 之间的整数分钟</span>
            )}
          </Field>

          <KvList items={statusItems} />

          <div className="settings-actions">
            <Button type="submit" variant="primary" disabled={!canSave}>
              保存
            </Button>
            {dirty && (
              <Button disabled={busy} onClick={handleReset}>
                取消
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={() => void run('已同步全部来源', () => api.syncModuleSources())}
            >
              <IconRefresh size={14} />
              立即同步
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  )
}
