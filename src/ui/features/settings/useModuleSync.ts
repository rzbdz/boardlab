/** State and operations of the module source sync schedule: on or off, the interval, 保存 and 立即同步. */
import { useEffect, useState } from 'react'
import type { ModuleSyncSettings } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { formatFriendlyDateTime, type KvItem } from '../../components/index.ts'
import { parseSyncInterval } from './settingsState.ts'

/** 当前策略 and 最近自动同步. */
export function moduleSyncStatusItems(sync: ModuleSyncSettings): KvItem[] {
  return [
    {
      label: '当前策略',
      value: sync.enabled ? `每 ${sync.intervalMinutes} 分钟自动同步` : '已关闭',
    },
    {
      label: '最近自动同步',
      value: sync.lastAutoSyncAt
        ? `${formatFriendlyDateTime(sync.lastAutoSyncAt)}${sync.lastAutoSyncMessage ? ` · ${sync.lastAutoSyncMessage}` : ''}`
        : '尚未触发',
      problem: sync.lastAutoSyncOk === false,
    },
  ]
}

export interface ModuleSyncModel {
  /** The schedule as saved. */
  saved: ModuleSyncSettings
  busy: boolean
  /** Whether the form turns the schedule on. */
  enabled: boolean
  setEnabled: (enabled: boolean) => void
  /** The interval in minutes, as typed. */
  minutesText: string
  /** Takes the digits of what was typed. */
  setMinutesText: (text: string) => void
  /** Whether the interval is a whole number of minutes from 1 to 43200. */
  minutesValid: boolean
  /** Whether the form differs from the saved schedule. */
  dirty: boolean
  canSave: boolean
  /** 当前策略 and 最近自动同步. */
  statusItems: KvItem[]
  save: () => void
  /** Puts the form back to the saved schedule. */
  reset: () => void
  /** 立即同步 every source. */
  syncNow: () => void
}

export function useModuleSync(): ModuleSyncModel {
  const { state, busy, run } = useShell()
  const saved = state.moduleSync

  const [enabled, setEnabled] = useState(saved.enabled)
  const [minutesText, setMinutes] = useState(String(saved.intervalMinutes))

  useEffect(() => {
    setEnabled(saved.enabled)
    setMinutes(String(saved.intervalMinutes))
  }, [saved.enabled, saved.intervalMinutes])

  const parsedMinutes = parseSyncInterval(minutesText)
  const minutesValid = parsedMinutes !== null
  const dirty = enabled !== saved.enabled || (enabled && parsedMinutes !== saved.intervalMinutes)
  const canSave = dirty && !busy && (!enabled || minutesValid)

  const save = () => {
    if (!canSave) return
    const nextInterval = enabled && parsedMinutes !== null ? parsedMinutes : saved.intervalMinutes
    const toastMsg = enabled ? `已保存：每 ${nextInterval} 分钟自动同步` : '已关闭定时同步'
    void run(toastMsg, async () => {
      await api.configureModuleSync({
        enabled,
        ...(enabled ? { intervalMinutes: nextInterval } : {}),
      })
    })
  }

  return {
    saved,
    busy,
    enabled,
    setEnabled,
    minutesText,
    setMinutesText: text => setMinutes(text.replace(/\D/g, '')),
    minutesValid,
    dirty,
    canSave,
    statusItems: moduleSyncStatusItems(saved),
    save,
    reset: () => {
      setEnabled(saved.enabled)
      setMinutes(String(saved.intervalMinutes))
    },
    syncNow: () => void run('已同步全部来源', () => api.syncModuleSources()),
  }
}
