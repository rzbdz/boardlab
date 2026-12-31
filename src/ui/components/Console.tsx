/** Serial Console component: SSE stream, die switcher, follow-scroll, lock-gated input. */
import { useEffect, useRef, useState } from 'react'
import { appPath } from '../api.ts'
import { StatusDot } from './Primitives.tsx'
import { overridable } from '../frontend/overridable.tsx'

export interface ConsoleDie {
  die: string
  online: boolean
}

export const Console = overridable('Console', function Console({
  boardName,
  dies,
  canSend,
  onSend,
  onError,
}: {
  boardName: string
  dies: ConsoleDie[]
  canSend: boolean
  onSend: (die: string | undefined, text: string) => Promise<unknown>
  onError: (message: string) => void
}) {
  const onlineDies = dies.filter(d => d.online)
  const [selectedDie, setSelectedDie] = useState<string | undefined>(onlineDies[0]?.die)
  const [text, setText] = useState('')
  const [status, setStatus] = useState<'connecting' | 'live' | 'closed' | 'retry'>('connecting')
  const outputRef = useRef<HTMLPreElement>(null)
  const sendingRef = useRef(Promise.resolve())

  const activeDie = onlineDies.some(d => d.die === selectedDie) ? selectedDie : onlineDies[0]?.die

  useEffect(() => {
    if (!onlineDies.length) {
      setStatus('closed')
      return
    }
    const pre = outputRef.current
    if (!pre) return
    pre.textContent = ''
    setStatus('connecting')

    const append = (chunk: string) => {
      const stick = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 12
      pre.textContent = (pre.textContent + chunk).slice(-200_000)
      if (stick) pre.scrollTop = pre.scrollHeight
    }

    const query = activeDie
      ? `/api/console?board=${encodeURIComponent(boardName)}&die=${encodeURIComponent(activeDie)}`
      : `/api/console?board=${encodeURIComponent(boardName)}`
    const source = new EventSource(appPath(query))

    source.addEventListener('history', event => {
      const lines = JSON.parse((event as MessageEvent).data) as string[]
      append(lines.length ? `${lines.join('\n')}\n` : '')
      setStatus('live')
    })
    source.addEventListener('output', event => {
      append(JSON.parse((event as MessageEvent).data) as string)
    })
    source.addEventListener('closed', () => setStatus('closed'))
    source.onerror = () => setStatus('retry')

    return () => source.close()
  }, [boardName, activeDie, onlineDies.length])

  const submit = () => {
    if (!canSend || !onlineDies.length) return
    const line = text
    setText('')
    sendingRef.current = sendingRef.current
      .then(() => onSend(activeDie, line))
      .then(() => {}, error => {
        onError((error as Error).message)
        setText(current => current || line)
      })
  }

  const statusText = !onlineDies.length
    ? '没有在线串口'
    : { connecting: '连接中…', live: '实时串口', closed: '串口已关闭', retry: '连接中断，重试中…' }[status]

  return (
    <div className="console-box">
      <div className="console-bar">
        <span className="console-live" data-testid="console-status">
          <StatusDot tone={status === 'live' ? 'online' : 'other'} />
          <span>{statusText}</span>
        </span>
        <div className="console-bar-right">
          {onlineDies.length > 1 && (
            <div role="group" aria-label="芯片切换" style={{ display: 'inline-flex', gap: 4 }}>
              {onlineDies.map(d => (
                <button
                  key={d.die}
                  type="button"
                  className={`console-die-btn ${activeDie === d.die ? 'active' : ''}`}
                  onClick={() => setSelectedDie(d.die)}
                >
                  {d.die}
                </button>
              ))}
            </div>
          )}
          <span>{canSend ? '可输入' : '只读'}</span>
        </div>
      </div>

      <pre ref={outputRef} className="console-output" data-testid="console-output" />

      <form
        className="console-input-row"
        onSubmit={event => {
          event.preventDefault()
          submit()
        }}
      >
        <span className="console-prompt" aria-hidden="true">&gt;</span>
        <input
          type="text"
          className="console-input"
          value={text}
          onChange={event => setText(event.target.value)}
          disabled={!canSend || !onlineDies.length}
          placeholder={!onlineDies.length ? '串口未连上' : canSend ? '输入命令后按回车' : '只读模式，拿锁后可输入'}
          aria-label="串口输入"
        />
      </form>
    </div>
  )
})
