/** Shell banner for pending module requests a person must answer. */
import { useEffect, useId, useMemo, useState } from 'react'
import type { ModuleRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import { Button } from '../components/index.ts'
import { useShell } from './context.ts'
import { ModuleRequestItem } from './ModuleRequestItem.tsx'
import { orderRequests, visibleRequests } from './moduleRequestOrder.ts'

export function ModuleRequestBanner() {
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

  if (!ordered.length) return null
  const { shown } = visibleRequests(ordered, expanded, keep)
  const { hidden } = visibleRequests(ordered, false, keep)

  return (
    <section className="request-banners" aria-label="待回答的模块请求">
      {/* Expanded, the list scrolls inside a bounded height; the focus stop lets a keyboard scroll it. */}
      <div id={listId} className={`request-banners-list${expanded ? ' is-expanded' : ''}`} tabIndex={expanded ? 0 : undefined}>
        {shown.map(request => (
          <ModuleRequestItem
            key={request.id}
            request={request}
            moduleName={modules.find(item => item.manifest.id === request.moduleId)?.manifest.name ?? request.moduleId}
            you={you}
            busy={busy}
            draft={drafts[request.id] ?? ''}
            onDraft={text => setDrafts(current => ({ ...current, [request.id]: text }))}
            onFocusChange={inside => setFocused(current => inside ? request.id : current === request.id ? null : current)}
            onAnswer={answer => void run('已回答模块请求', () => api.answerModuleRequest(request.id, answer))}
            onCancel={() => void run('已取消模块请求', () => api.cancelModuleRequest(request.id))}
          />
        ))}
      </div>
      {hidden > 0 && (
        <Button
          variant="plain"
          className="request-banners-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? '收起' : `还有 ${hidden} 条待回答`}
        </Button>
      )}
    </section>
  )
}
