/** The pending module requests the shell shows: which, in what order, the answers being typed, and answering. */
import { useEffect, useId, useMemo, useState } from 'react'
import type { ModuleRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import { useShell } from './context.ts'
import type { ModuleRequestItemProps } from './ModuleRequestItem.tsx'
import { orderRequests, visibleRequests } from './moduleRequestOrder.ts'

export interface ModuleRequestsModel {
  /** Every pending request, those that expire first first. */
  requests: ModuleRequest[]
  /** The requests to show now; see `visibleRequests`. */
  shown: ModuleRequest[]
  /** How many the collapsed list leaves out; the toggle shows while this is not 0. */
  hidden: number
  expanded: boolean
  toggleExpanded: () => void
  /** The id of the list, for the toggle's `aria-controls`. */
  listId: string
  /** The props of one request's item: its module's name, the answer being typed, answering and cancelling. */
  item: (request: ModuleRequest) => ModuleRequestItemProps
}

/** The module requests' view model, read again on every refresh of the shell; call it inside the shell. */
export function useModuleRequests(): ModuleRequestsModel {
  const { refreshKey, busy, run, modules, you } = useShell()
  const listId = useId()
  const [requests, setRequests] = useState<ModuleRequest[]>([])
  const [expanded, setExpanded] = useState(false)
  // Answers being typed live here, not in each request, so they survive a request moving out of view and back.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [focused, setFocused] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api.moduleRequests()
      .then(res => { if (alive) setRequests(Array.isArray(res?.requests) ? res.requests : []) })
      .catch(() => {})
    return () => { alive = false }
  }, [refreshKey])

  useEffect(() => {
    const open = new Set(requests.map(request => request.id))
    setDrafts(current => Object.keys(current).every(id => open.has(id))
      ? current
      : Object.fromEntries(Object.entries(current).filter(([id]) => open.has(id))))
  }, [requests])

  const ordered = useMemo(() => orderRequests(requests), [requests])
  const keep = useMemo(() => new Set([
    ...Object.keys(drafts).filter(id => drafts[id]),
    ...(focused ? [focused] : []),
  ]), [drafts, focused])

  return {
    requests: ordered,
    shown: visibleRequests(ordered, expanded, keep).shown,
    hidden: visibleRequests(ordered, false, keep).hidden,
    expanded,
    toggleExpanded: () => setExpanded(value => !value),
    listId,
    item: request => ({
      request,
      moduleName: modules.find(item => item.manifest.id === request.moduleId)?.manifest.name ?? request.moduleId,
      you,
      busy,
      draft: drafts[request.id] ?? '',
      onDraft: text => setDrafts(current => ({ ...current, [request.id]: text })),
      onFocusChange: inside => setFocused(current => inside ? request.id : current === request.id ? null : current),
      onAnswer: answer => void run('已回答模块请求', () => api.answerModuleRequest(request.id, answer)),
      onCancel: () => void run('已取消模块请求', () => api.cancelModuleRequest(request.id)),
    }),
  }
}
