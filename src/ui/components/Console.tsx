/** Serial Console component: SSE stream, die switcher, follow-scroll, lock-gated input. */
import { useEffect, useRef, useState } from 'react'
import { StatusDot } from './Primitives.tsx'
import { asConsoleEvent, consoleLines, formatConsoleTimestamp, highlightConsoleText, type ConsoleEvent } from './consoleFormat.ts'

export interface ConsoleDie {
  die: string
  online: boolean
}

export function Console({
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
  const outputRef = useRef<HTMLDivElement>(null)
  const sendingRef = useRef(Promise.resolve())
  const [lines, setLines] = useState<ConsoleEvent[]>([])
  const [history, setHistory] = useState<ConsoleEvent[]>([])
  const [replayMode, setReplayMode] = useState(false)

  const activeDie = onlineDies.some(d => d.die === selectedDie) ? selectedDie : onlineDies[0]?.die

  useEffect(() => {
    if (!onlineDies.length) {
      setStatus('closed')
      return
    }
    if (!outputRef.current) return
    setLines([])
    setHistory([])
    setReplayMode(false)
    setStatus('connecting')

    const append = (value: unknown, historical = false) => {
      const event = asConsoleEvent(value)
      const timestamped = event.timestamp ? event : { ...event, timestamp: new Date().toISOString() }
      const next = consoleLines(timestamped)
      if (historical) setHistory(current => [...current, ...next].slice(-500))
      setLines(current => [...current, ...next].slice(-1000))
    }

    const query = activeDie
      ? `/api/console?board=${encodeURIComponent(boardName)}&die=${encodeURIComponent(activeDie)}`
      : `/api/console?board=${encodeURIComponent(boardName)}`
    const source = new EventSource(query)

    source.addEventListener('history', event => {
      const entries = JSON.parse((event as MessageEvent).data) as unknown[]
      entries.forEach(entry => append(entry, true))
      setStatus('live')
    })
    source.addEventListener('output', event => {
      append(JSON.parse((event as MessageEvent).data))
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

  const visibleLines = replayMode ? history : lines

  useEffect(() => {
    const output = outputRef.current
    if (output && !replayMode) output.scrollTop = output.scrollHeight
  }, [lines, replayMode])

  return (
    <div className="console-box">
      <div className="console-bar">
        <span className="console-live" data-testid="console-status">
          <StatusDot tone={status === 'live' ? 'online' : 'other'} />
          <span aria-live="polite">{statusText}</span>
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
          <button type="button" className="console-replay-btn" onClick={() => setReplayMode(value => !value)} disabled={!history.length}>
            {replayMode ? '返回实时' : '重放历史'}
          </button>
        </div>
      </div>

      <div ref={outputRef} className="console-output" data-testid="console-output" aria-live="off">
        {visibleLines.map((line, index) => (
          <div className={`console-line console-level-${line.level ?? 'info'}`} key={`${index}:${line.timestamp ?? ''}:${line.text}`}>
            <span className="console-rail" aria-hidden="true">{line.phase || '·'}</span>
            {line.timestamp && <time className="console-timestamp">{formatConsoleTimestamp(line.timestamp)}</time>}
            <span className="console-text">{highlightConsoleText(line.text).map((token, tokenIndex) => (
              <span className={`console-highlight-${token.emphasis}`} key={`${tokenIndex}:${token.text}`}>{token.text}</span>
            ))}</span>
          </div>
        ))}
      </div>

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
}
