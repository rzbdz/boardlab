/** Serial Console component: SSE stream, die switcher, follow-scroll, lock-gated input. */
import { useEffect, useRef, useState } from 'react'
import { appPath } from '../api.ts'
import { StatusDot } from './Primitives.tsx'
import {
  decorateConsoleLine,
  formatConsoleTimestamp,
  splitConsoleChunk,
  trimConsoleLines,
  type ConsoleLine,
} from './consolePresentation.ts'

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
  const [lines, setLines] = useState<ConsoleLine[]>([])
  const [partial, setPartial] = useState<ConsoleLine | null>(null)
  const [showTimestamps, setShowTimestamps] = useState(true)
  const [decorateOutput, setDecorateOutput] = useState(true)
  const [replay, setReplay] = useState(0)
  const outputRef = useRef<HTMLDivElement>(null)
  const sendingRef = useRef(Promise.resolve())
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const lineIdRef = useRef(0)
  const partialRef = useRef('')

  const activeDie = onlineDies.some(d => d.die === selectedDie) ? selectedDie : onlineDies[0]?.die

  useEffect(() => {
    if (!onlineDies.length) {
      setStatus('closed')
      setLines([])
      setPartial(null)
      partialRef.current = ''
      return
    }
    const output = outputRef.current
    if (!output) return
    setLines([])
    setPartial(null)
    partialRef.current = ''
    setStatus('connecting')

    const append = (chunk: string, flush = false) => {
      const { lines: completeLines, remainder } = splitConsoleChunk(partialRef.current, chunk, flush)
      partialRef.current = remainder
      const now = Date.now()
      const completed = completeLines.map(value => decorateConsoleLine(value, ++lineIdRef.current, now))
      if (completed.length) setLines(current => trimConsoleLines([...current, ...completed]))
      setPartial(remainder ? decorateConsoleLine(remainder, ++lineIdRef.current, now) : null)
    }

    const query = activeDie
      ? `/api/console?board=${encodeURIComponent(boardName)}&die=${encodeURIComponent(activeDie)}`
      : `/api/console?board=${encodeURIComponent(boardName)}`
    const source = new EventSource(appPath(query))

    source.addEventListener('history', event => {
      const history = JSON.parse((event as MessageEvent).data) as string[]
      append(history.length ? `${history.join('\n')}\n` : '')
      setStatus('live')
    })
    source.addEventListener('output', event => append(JSON.parse((event as MessageEvent).data) as string))
    source.addEventListener('closed', event => {
      append('', true)
      setStatus('closed')
      if ((event as MessageEvent).data) onErrorRef.current(`串口已关闭：${(event as MessageEvent).data}`)
    })
    source.onerror = () => setStatus('retry')

    return () => source.close()
  }, [boardName, activeDie, onlineDies.length, replay])

  useEffect(() => {
    const output = outputRef.current
    if (!output) return
    const stick = output.scrollTop + output.clientHeight >= output.scrollHeight - 24
    if (stick) output.scrollTop = output.scrollHeight
  }, [lines, partial])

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
  const renderedLines = partial ? [...lines, partial] : lines

  return (
    <div className="console-box">
      <div className="console-bar">
        <span className="console-live" data-testid="console-status">
          <StatusDot tone={status === 'live' ? 'online' : 'other'} />
          <span>{statusText}</span>
        </span>
        <div className="console-bar-right">
          {onlineDies.length > 1 && (
            <div className="console-die-switcher" role="group" aria-label="芯片切换">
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
          <button
            type="button"
            className="console-tool-btn"
            aria-pressed={showTimestamps}
            onClick={() => setShowTimestamps(value => !value)}
          >
            时间
          </button>
          <button
            type="button"
            className="console-tool-btn"
            aria-pressed={decorateOutput}
            onClick={() => setDecorateOutput(value => !value)}
          >
            标记
          </button>
          <button
            type="button"
            className="console-tool-btn"
            data-testid="console-replay"
            onClick={() => setReplay(value => value + 1)}
            disabled={!onlineDies.length}
          >
            重放历史
          </button>
          <span>{canSend ? '可输入' : '只读'}</span>
        </div>
      </div>

      <div ref={outputRef} className="console-output" data-testid="console-output" role="log" aria-live="off">
        {renderedLines.map(line => (
          <div key={line.id} className={`console-line ${decorateOutput ? `tone-${line.tone}` : ''} ${line.boot ? 'is-boot' : ''}`}>
            {showTimestamps && <time className="console-timestamp" dateTime={new Date(line.receivedAt).toISOString()}>{formatConsoleTimestamp(line.receivedAt)}</time>}
            <span className="console-line-text">{line.text || '\u00a0'}</span>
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
