/** One pending module request in the shell banner: who asks, the prompt, and the ways to answer. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ModuleRequest } from '../../shared/types.ts'
import { Button, Panel, beforeChinese, displayHolder, formatFriendlyDateTime } from '../components/index.ts'
import { overridable } from '../frontend/overridable.tsx'
import { overflows } from './moduleRequestOrder.ts'

export interface RequestAskerProps {
  request: ModuleRequest
  /** The asking module's name. */
  moduleName: string
  you: string
}

/** Who asks: the agent or person behind the request and the module it asks through, or only the module. */
export const RequestAsker = overridable('RequestAsker', function RequestAsker({ request, moduleName, you }: RequestAskerProps) {
  if (!request.requester) return <div className="request-banner-meta" title={request.moduleId}>{moduleName}</div>
  const asker = displayHolder(request.requester, you)
  return (
    <div className="request-banner-meta">
      <span className="request-banner-asker" title={asker.tooltip}>{asker.label}</span>
      {beforeChinese(asker.label).slice(asker.label.length)}通过「<span title={request.moduleId}>{moduleName}</span>」提问
    </div>
  )
})

export interface RequestPromptProps {
  /** The question. */
  text: string
}

/** The prompt, limited to a few lines with 展开 / 收起 when it does not fit. */
export const RequestPrompt = overridable('RequestPrompt', function RequestPrompt({ text }: RequestPromptProps) {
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
})

export interface ModuleRequestItemProps {
  request: ModuleRequest
  /** The asking module's name. */
  moduleName: string
  you: string
  /** Whether another action runs, which blocks answering. */
  busy: boolean
  /** The answer typed so far, kept by the banner. */
  draft: string
  onDraft: (text: string) => void
  /** Whether the focus is inside the item, which keeps it on screen. */
  onFocusChange: (focused: boolean) => void
  onAnswer: (answer: string) => void
  onCancel: () => void
}

/** One request: who asks, the question, when it expires, and the choices or a text answer. */
export const ModuleRequestItem = overridable('ModuleRequestItem', function ModuleRequestItem({
  request,
  moduleName,
  you,
  busy,
  draft,
  onDraft,
  onFocusChange,
  onAnswer,
  onCancel,
}: ModuleRequestItemProps) {
  return (
    <Panel padded className="request-banner" onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)}>
      <div className="request-banner-main">
        <RequestAsker request={request} moduleName={moduleName} you={you} />
        <RequestPrompt text={request.prompt} />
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
})
