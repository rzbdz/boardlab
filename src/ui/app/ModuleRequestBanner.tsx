/** Shell banner for pending module requests a person must answer. */
import { useEffect, useState } from 'react'
import type { ModuleRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import { Button, Panel, formatFriendlyDateTime } from '../components/index.ts'
import { useShell } from './context.ts'

export function RequestBanner({
  request,
  moduleName,
  busy,
  onAnswer,
  onCancel,
}: {
  request: ModuleRequest
  moduleName: string
  busy: boolean
  onAnswer: (answer: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState('')
  return (
    <Panel padded className="request-banner">
      <div className="request-banner-main">
        <div className="request-banner-meta" title={request.moduleId}>{moduleName}</div>
        <div className="request-banner-prompt">{request.prompt}</div>
        <div className="request-banner-meta">到期：{formatFriendlyDateTime(request.expiresAt)}</div>
      </div>
      <div className="request-banner-actions">
        {request.choices.length ? request.choices.map(choice => (
          <Button key={choice} disabled={busy} onClick={() => onAnswer(choice)}>
            {choice}
          </Button>
        )) : (
          <>
            <input
              className="input request-banner-input"
              value={text}
              aria-label="回答"
              placeholder="输入回答…"
              onChange={event => setText(event.target.value)}
              onKeyDown={event => {
                // Enter that confirms an input-method candidate belongs to the input method, not to the answer.
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || busy || !text.trim()) return
                onAnswer(text)
              }}
            />
            <Button variant="primary" disabled={busy || !text.trim()} onClick={() => onAnswer(text)}>回答</Button>
          </>
        )}
        <Button variant="plain" disabled={busy} onClick={onCancel}>取消请求</Button>
      </div>
    </Panel>
  )
}

export function ModuleRequestBanner() {
  const { refreshKey, busy, run, modules } = useShell()
  const [requests, setRequests] = useState<ModuleRequest[]>([])

  useEffect(() => {
    let alive = true
    api.moduleRequests()
      .then(res => { if (alive) setRequests(Array.isArray(res?.requests) ? res.requests : []) })
      .catch(() => {})
    return () => { alive = false }
  }, [refreshKey])

  if (!requests.length) return null

  return (
    <section className="request-banners" aria-label="待回答的模块请求">
      {requests.map(request => (
        <RequestBanner
          key={request.id}
          request={request}
          moduleName={modules.find(item => item.manifest.id === request.moduleId)?.manifest.name ?? request.moduleId}
          busy={busy}
          onAnswer={answer => void run('已回答模块请求', () => api.answerModuleRequest(request.id, answer))}
          onCancel={() => void run('已取消模块请求', () => api.cancelModuleRequest(request.id))}
        />
      ))}
    </section>
  )
}
