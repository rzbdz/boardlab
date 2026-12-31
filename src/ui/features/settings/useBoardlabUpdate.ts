/** State and operations of BoardLab's own version and update: channel, what is running, and 升级 / 部署. */
import type { BoardlabUpdateInfo, UpdateChannel, UpgradeResult } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { formatFriendlyDateTime, type KvItem, type SegmentedOption } from '../../components/index.ts'

export const UPDATE_CHANNEL_OPTIONS: Array<SegmentedOption<UpdateChannel>> = [
  { key: 'stable', label: '稳定版 (Tag)' },
  { key: 'preview', label: '预览版 (main)' },
]

/** The running version: its tag or version, with the commit. */
export function formatCurrentVersion(info: BoardlabUpdateInfo): string {
  const tag = info.runningTag ?? info.currentTag
  const commit = info.runningCommit ?? info.currentCommit
  const version = info.runningVersion || info.currentVersion
  if (tag) return commit ? `${tag} (${commit})` : tag
  const v = version.startsWith('v') ? version : `v${version}`
  return commit ? `${v} (${commit})` : v
}

/** What the update channel says, and whether that is a problem. */
export function formatRemoteStatus(info: BoardlabUpdateInfo): { text: string, problem?: boolean } {
  switch (info.status) {
    case 'undeployed': {
      const src = info.sourceCommit ?? info.latestCommit ?? info.latestVersion ?? '最新提交'
      return { text: `源码已是最新（${src}），但还没有部署${info.ignored ? '（已忽略）' : ''}` }
    }
    case 'update-available': {
      const target = info.latestVersion ?? '新版本'
      const detail = info.channel === 'preview'
        ? `${target}${info.behindCount ? `（落后 ${info.behindCount} 个提交）` : ''}${info.latestSummary ? ` · ${info.latestSummary}` : ''}`
        : target
      return { text: `发现新版本 ${detail}${info.ignored ? '（已忽略）' : ''}` }
    }
    case 'no-tags':
      return { text: '暂无正式发布 Tag（发布首个 vX.Y.Z tag 后生效，或切换到「预览版 (main)」）' }
    case 'up-to-date':
      return { text: `已是最新${info.latestVersion ? ` (${info.latestVersion})` : ''}` }
    case 'ahead':
      return { text: `当前提交领先于最新稳定版${info.latestVersion ? ` (${info.latestVersion})` : ''}` }
    case 'error':
      return { text: info.error || '检查更新失败', problem: true }
    default:
      return { text: '尚未检查' }
  }
}

export interface BoardlabUpdateModel {
  info: BoardlabUpdateInfo
  busy: boolean
  channelOptions: Array<SegmentedOption<UpdateChannel>>
  /** What the chosen channel follows. */
  channelHint: string
  /** 当前运行, 通道状态 and 最近检查. */
  versionItems: KvItem[]
  /** 部署 when the source is newer than what runs, else 立即升级. */
  actionLabel: string
  /** The upgrade button's label: `actionLabel`, or 部署中… / 升级中… while it runs. */
  upgradeLabel: string
  /** Why upgrading has to wait (locked boards, a scan); null when it can go ahead. */
  blockedReason: string | null
  /** Whether to offer 切换到预览版 (main): the stable channel has no tags yet. */
  offerPreview: boolean
  setChannel: (channel: UpdateChannel) => void
  /** Asks for confirmation, then upgrades or deploys and restarts boardd. */
  upgrade: () => void
  /** 忽略此次更新. */
  ignore: () => void
  /** 恢复提醒 for an ignored update. */
  restoreReminder: () => void
  /** 检查更新 now. */
  check: () => void
}

export function useBoardlabUpdate(): BoardlabUpdateModel {
  const { state, busy, run, confirm } = useShell()
  const info = state.updates.boardlab

  const isUndeployed = info.status === 'undeployed'
  const actionLabel = isUndeployed ? '部署' : '立即升级'
  const lockedBoards = state.boards.filter(b => b.lease !== null)
  const scanRunning = state.scan?.status === 'running'
  const blockedReason = lockedBoards.length > 0
    ? `当前有 ${lockedBoards.length} 块板子持锁中（${lockedBoards.map(b => b.name).join('、')}），全部放锁后才可${actionLabel}`
    : scanRunning
      ? `当前正在执行扫描，请等待扫描结束后再${actionLabel}`
      : null

  const remoteStatus = formatRemoteStatus(info)
  const versionItems: KvItem[] = [
    { label: '当前运行', value: formatCurrentVersion(info), mono: true },
    { label: '通道状态', value: remoteStatus.text, problem: remoteStatus.problem },
    {
      label: '最近检查',
      value: info.checkedAt ? formatFriendlyDateTime(info.checkedAt) : '尚未检查',
    },
  ]

  const setChannel = (next: UpdateChannel) => {
    if (next === info.channel || busy) return
    void run(
      next === 'preview' ? '已切换到预览版 (main) 通道' : '已切换到稳定版 (Tag) 通道',
      () => api.setUpdateChannel(next),
    )
  }

  const upgrade = () => {
    if (blockedReason || !info.updateAvailable) return
    if (isUndeployed) {
      const src = info.sourceCommit ?? info.latestCommit ?? info.latestVersion ?? '当前源码'
      confirm({
        title: '部署 BoardLab',
        body: `将重新构建当前源码（${src}）并重启 boardd。部署期间服务会短暂不可用。`,
        action: '部署',
        toastLabel: res => (res as UpgradeResult | undefined)?.message || `已部署 ${src}`,
        run: () => api.upgradeBoardlab(info.channel),
      })
      return
    }
    const targetText = info.channel === 'preview'
      ? `最新 main 提交 ${info.latestVersion ?? ''}`.trim()
      : (info.latestVersion ?? '最新稳定版')
    confirm({
      title: `立即升级 BoardLab`,
      body: `将升级到 ${targetText} 并重新构建服务。升级期间服务会短暂不可用。`,
      action: '立即升级',
      toastLabel: res => (res as UpgradeResult | undefined)?.message || `已升级到 ${targetText}`,
      run: () => api.upgradeBoardlab(info.channel),
    })
  }

  return {
    info,
    busy,
    channelOptions: UPDATE_CHANNEL_OPTIONS,
    channelHint: info.channel === 'preview'
      ? '跟踪 main 分支，有新提交即提醒。'
      : '跟踪正式发布 Tag（vX.Y.Z），有新版本即提醒。',
    versionItems,
    actionLabel,
    upgradeLabel: info.upgrading ? (isUndeployed ? '部署中…' : '升级中…') : actionLabel,
    blockedReason,
    offerPreview: info.status === 'no-tags' && info.channel === 'stable',
    setChannel,
    upgrade,
    ignore: () => void run('已忽略此次 BoardLab 更新', () => api.ignoreUpdates({ scope: 'boardlab' })),
    restoreReminder: () => void run('已恢复 BoardLab 更新提醒', () => api.ignoreUpdates({ scope: 'clear', id: 'boardlab' })),
    check: () => void run('已完成更新检查', () => api.checkUpdates(true)),
  }
}
