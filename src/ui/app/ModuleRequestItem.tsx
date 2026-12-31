/** One pending module request in the shell banner: who asks, the prompt, and the ways to answer. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ModuleRequest } from '../../shared/types.ts'
import { Button, Panel, beforeChinese, displayHolder, formatFriendlyDateTime } from '../components/index.ts'
import { overflows } from './moduleRequestOrder.ts'

function Asker({ request, moduleName, you }: { request: ModuleRequest, moduleName: string, you: string }) {
  if (!request.requester) return <div className="request-banner-meta" title={request.moduleId}>{moduleName}</div>
  const asker = displayHolder(request.requester, you)
  return (
    <div className="request-banner-meta">
      <span className="request-banner-asker" title={asker.tooltip}>{asker.label}</span>
      {beforeChinese(asker.label).slice(asker.label.length)}通过「<span title={request.moduleId}>{moduleName}</span>」提问
    </div>
  )
}

/** The prompt, limited to a few lines with 展开 / 收起 when it does not fit. */
function Prompt({ text }: { text: string }) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  const openRef = useRef(open)
  openRef.current = open

  useLayoutEffect(() => {
    if (!open) setClipped(overflows(ref.current))
  }, [text, open])

  // A narrower window can clip a prompt that fitted before, and a wider one can make it fit.
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => { if (!openRef.current) setClipped(overflows(element)) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <>
      <div id={id} ref={ref} className={`request-banner-prompt${open ? ' is-open' : ''}`}>{text}</div>
      {(clipped || open) && (
        <Button variant="plain" className="request-banner-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
          {open ? '收起' : '展开'}
        </Button>
      )}
    </>
  )
}

export function ModuleRequestItem({
  request,
  moduleName,
  you,
  busy,
  draft,
  onDraft,
  onFocusChange,
  onAnswer,
  onCancel,
}: {
  request: ModuleRequest
  moduleName: string
  you: string
  busy: boolean
  draft: string
  onDraft: (text: string) => void
  onFocusChange: (focused: boolean) => void
  onAnswer: (answer: string) => void
  onCancel: () => void
}) {
  return (
    <Panel padded className="request-banner" onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)}>
      <div className="request-banner-main">
        <Asker request={request} moduleName={moduleName} you={you} />
        <Prompt text={request.prompt} />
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
              value={draft}
              aria-label="回答"
              placeholder="输入回答…"
              onChange={event => onDraft(event.target.value)}
              onKeyDown={event => {
                // Enter that confirms an input-method candidate belongs to the input method, not to the answer.
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || busy || !draft.trim()) return
                onAnswer(draft)
              }}
            />
            <Button variant="primary" disabled={busy || !draft.trim()} onClick={() => onAnswer(draft)}>回答</Button>
          </>
        )}
        <Button variant="plain" disabled={busy} onClick={onCancel}>取消请求</Button>
      </div>
    </Panel>
  )
}
