/** BoardLab 版本与更新: the update channel, what runs, and 升级 / 部署, 忽略 and 检查更新. */
import { Button, IconRefresh, KvList, Panel, Segmented } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardlabUpdateModel } from './useBoardlabUpdate.ts'

export interface BoardlabUpdateSectionProps {
  /** From `useBoardlabUpdate()`. */
  update: BoardlabUpdateModel
}

export const BoardlabUpdateSection = overridable('BoardlabUpdateSection', function BoardlabUpdateSection({ update }: BoardlabUpdateSectionProps) {
  const { info, busy, blockedReason } = update
  return (
    <Panel padded>
      <div className="stack-20">
        <div className="settings-card-head">
          <div className="settings-card-title-wrap">
            <h2 className="settings-card-title">BoardLab 版本与更新</h2>
            <p className="settings-card-sub">
              {update.channelHint}
            </p>
          </div>
          <Segmented
            label="更新通道"
            options={update.channelOptions}
            value={info.channel}
            onChange={update.setChannel}
          />
        </div>

        <KvList items={update.versionItems} />

        {info.updateAvailable && blockedReason && (
          <div className="settings-warn">{blockedReason}</div>
        )}

        <div className="settings-actions">
          {info.updateAvailable && (
            <>
              <Button
                variant="primary"
                disabled={busy || info.upgrading || Boolean(blockedReason)}
                title={blockedReason ?? undefined}
                onClick={update.upgrade}
              >
                {update.upgradeLabel}
              </Button>
              {info.ignored ? (
                <Button disabled={busy} onClick={update.restoreReminder}>
                  恢复提醒
                </Button>
              ) : (
                <Button disabled={busy} onClick={update.ignore}>
                  忽略此次更新
                </Button>
              )}
            </>
          )}

          {update.offerPreview && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => update.setChannel('preview')}
            >
              切换到预览版 (main)
            </Button>
          )}

          <Button disabled={busy} onClick={update.check}>
            <IconRefresh size={14} />
            检查更新
          </Button>
        </div>
      </div>
    </Panel>
  )
})
