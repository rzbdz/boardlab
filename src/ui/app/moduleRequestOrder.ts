/** Which pending module requests the shell banner shows, and in what order. */
import type { ModuleRequest } from '../../shared/types.ts'

/** Requests shown while the list is collapsed, not counting ones the person is working on. */
export const COLLAPSED_LIMIT = 2

const time = (iso: string) => {
  const value = Date.parse(iso)
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
}

/** The requests that expire first come first; requests never change their deadline, so the order of two stays put. */
export function orderRequests(requests: ModuleRequest[]): ModuleRequest[] {
  return [...requests].sort((a, b) =>
    time(a.expiresAt) - time(b.expiresAt) || time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The requests to show: all of them when expanded; otherwise the first `COLLAPSED_LIMIT` plus every request in `keep`
 * (one the person is typing into or has the focus in), so a request arriving or ending never takes away their work.
 */
export function visibleRequests(ordered: ModuleRequest[], expanded: boolean, keep: ReadonlySet<string>): { shown: ModuleRequest[], hidden: number } {
  if (expanded) return { shown: ordered, hidden: 0 }
  const shown = ordered.filter((request, index) => index < COLLAPSED_LIMIT || keep.has(request.id))
  return { shown, hidden: ordered.length - shown.length }
}

/** Whether a clamped element hides part of its text; an element the browser has not laid out never does. */
export function overflows(element: { scrollHeight: number, clientHeight: number } | null): boolean {
  if (!element) return false
  return element.scrollHeight - element.clientHeight > 1
}
