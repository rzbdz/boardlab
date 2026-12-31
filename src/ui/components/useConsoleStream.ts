/** The serial console's stream, follow-scroll and input, for `Console` and for an override of it. */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { appPath } from '../api.ts'

export interface ConsoleDie {
  die: string
  online: boolean
}

export type ConsoleStatus = 'connecting' | 'live' | 'closed' | 'retry'

export interface ConsoleStreamOptions {
  boardName: string
  dies: ConsoleDie[]
  /** Whether the viewer may type: they hold the lock. */
  canSend: boolean
  onSend: (die: string | undefined, text: string) => Promise<unknown>
  onError: (message: string) => void
}

export interface ConsoleStreamView {
  /** The dies whose serial port is online; the console shows one at a time. */
  onlineDies: ConsoleDie[]
  /** The die shown, when there are any online. */
  activeDie: string | undefined
  selectDie: (die: string) => void
  status: ConsoleStatus
  /** The status in words: 实时串口, 连接中…, … */
  statusText: string
  /**
   * Attach to the element the output goes into. The stream writes its `textContent` and keeps it scrolled to the end
   * while the reader is at the end; React must not render children into it.
   */
  outputRef: RefObject<HTMLPreElement>
  /** The input line. */
  text: string
  setText: (text: string) => void
  /** Sends the input line to the active die and clears it; it comes back when sending fails. */
  submit: () => void
  /** Whether the input is closed: read-only or no die online. */
  inputDisabled: boolean
  inputPlaceholder: string
}

export function useConsoleStream({ boardName, dies, canSend, onSend, onError }: ConsoleStreamOptions): ConsoleStreamView {
  const onlineDies = dies.filter(d => d.online)
  const [selectedDie, setSelectedDie] = useState<string | undefined>(onlineDies[0]?.die)
  const [text, setText] = useState('')
  const [status, setStatus] = useState<ConsoleStatus>('connecting')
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

  return {
    onlineDies,
    activeDie,
    selectDie: setSelectedDie,
    status,
    statusText,
    outputRef,
    text,
    setText,
    submit,
    inputDisabled: !canSend || !onlineDies.length,
    inputPlaceholder: !onlineDies.length ? '串口未连上' : canSend ? '输入命令后按回车' : '只读模式，拿锁后可输入',
  }
}
