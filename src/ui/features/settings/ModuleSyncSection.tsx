/** 模块源定时同步: the schedule switch, the interval, the last automatic sync, 保存 and 立即同步. */
import { Button, Field, IconRefresh, KvList, Panel, Switch } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { ModuleSyncModel } from './useModuleSync.ts'

export interface ModuleSyncSectionProps {
  /** From `useModuleSync()`. */
  sync: ModuleSyncModel
}

export const ModuleSyncSection = overridable('ModuleSyncSection', function ModuleSyncSection({ sync }: ModuleSyncSectionProps) {
  const { busy, enabled, minutesValid } = sync
  return (
    <Panel padded>
      <form
        className="stack-20"
        onSubmit={event => {
          event.preventDefault()
          sync.save()
        }}
      >
        <div className="settings-card-head">
          <div className="settings-card-title-wrap">
            <h2 className="settings-card-title">模块源定时同步</h2>
            <p className="settings-card-sub">后台按设定间隔自动同步所有已启用的模块源并检查更新。</p>
          </div>
          <Switch
            checked={enabled}
            disabled={busy}
            label="启用模块源定时同步"
            onChange={sync.setEnabled}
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
              aria-invalid={enabled && !minutesValid || undefined}
              autoComplete="off"
              disabled={busy || !enabled}
              value={sync.minutesText}
              placeholder="10"
              onChange={event => sync.setMinutesText(event.target.value)}
            />
            <span className="settings-minutes-unit">分钟</span>
          </div>
          {enabled && !minutesValid && (
            <span className="settings-error">请输入 1 到 43200 之间的整数分钟</span>
          )}
        </Field>

        <KvList items={sync.statusItems} />

        <div className="settings-actions">
          <Button type="submit" variant="primary" disabled={!sync.canSave}>
            保存
          </Button>
          {sync.dirty && (
            <Button disabled={busy} onClick={sync.reset}>
              取消
            </Button>
          )}
          <Button disabled={busy} onClick={sync.syncNow}>
            <IconRefresh size={14} />
            立即同步
          </Button>
        </div>
      </form>
    </Panel>
  )
})
