/** Shared pure display formatting helpers. */
import { describeHolder, holderLabels, type HolderContext } from '../../shared/holder.ts'

const pad = (n: number) => String(n).padStart(2, '0')

export function formatTime(iso: string | null, withDate = true): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return withDate ? `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${clock}` : clock
}

export function formatShortClock(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return sameDay ? hm : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`
}

/** Local human-readable timestamp for technical details: "12 月 9 日 06:17:59" (with year if different). */
export function formatLocalDateTime(iso: string | null, now = new Date()): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return iso
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const datePart = d.getFullYear() === now.getFullYear()
    ? `${d.getMonth() + 1} 月 ${d.getDate()} 日`
    : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
  return `${datePart} ${clock}`
}

/** Friendly relative day + clock: "今天 13:16", "昨天 13:16", "12 月 6 日 09:20". */
export function formatFriendlyDateTime(iso: string | null, now = new Date()): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return '—'
  const keyOf = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`
  const key = keyOf(d)
  const today = keyOf(now)
  const yesterday = keyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (key === today) return `今天 ${hm}`
  if (key === yesterday) return `昨天 ${hm}`
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`
}

export function formatDuration(startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime()
  const end = endIso ? new Date(endIso).getTime() : Date.now()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—'
  const sec = Math.floor((end - start) / 1000)
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分 ${sec % 60} 秒`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时 ${min % 60} 分`
  const days = Math.floor(hr / 24)
  return `${days} 天 ${hr % 24} 小时`
}

export function shortLink(link: string): string {
  const port = link.match(/-usb-\d+:([\d.]+):/)?.[1]
  return port ? `USB ${port}` : link.split('/').at(-1) ?? link
}

export function shortenLinks(text: string): string {
  return text.replace(/\/dev\/serial\/by-path\/\S+/g, link => shortLink(link))
}

export interface HolderDisplay {
  label: string
  /** The full holder string. */
  tooltip: string
  /** The same actor, whatever session it runs in. */
  key: string
  isAgent: boolean
  isYou: boolean
  /** An agent working for the viewer. */
  isYours: boolean
  /** The person's name or the agent's client, for an avatar letter. */
  name: string
}

/**
 * How a holder reads to the viewer `you`: 你, a person's name, 你的 codex, a 的 codex（lab-b）. Pass the other holders
 * shown next to it (one board's lease and queue) so two runs of one client get their session tag, and `remote` for a
 * board another host owns.
 */
export function displayHolder(holder: string, you?: string, together: string[] = [], context: HolderContext = {}): HolderDisplay {
  const info = describeHolder(holder, you, context)
  const label = together.length ? holderLabels([holder, ...together], you, context).get(holder) ?? info.label : info.label
  return { label, tooltip: info.tooltip, key: info.key, isAgent: info.isAgent, isYou: info.isYou, isYours: info.isYours, name: info.name ?? holder }
}

/** The holder's own words without "你" (the top bar's user button). */
export function shortHolder(holder: string): string {
  return describeHolder(holder).label
}

/** A label followed by Chinese text: a space only after Latin ("codex 在用", "你在用", "a（lab-b）在用"). */
export function beforeChinese(label: string): string {
  return /[A-Za-z0-9]$/.test(label) ? `${label} ` : label
}

/** A label inside a Chinese sentence: spaces only next to Latin ("由 troy 在用", "由你的 codex 在用"). */
export function inChinese(label: string): string {
  return `${/^[A-Za-z0-9]/.test(label) ? ' ' : ''}${beforeChinese(label)}`
}
