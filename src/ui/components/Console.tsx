/** Serial Console component: SSE stream, die switcher, follow-scroll, lock-gated input. */
import type { RefObject } from 'react'
import { StatusDot } from './Primitives.tsx'
import { useConsoleStream, type ConsoleDie, type ConsoleStatus, type ConsoleStreamOptions } from './useConsoleStream.ts'
import { overridable } from '../frontend/overridable.tsx'

export type { ConsoleDie } from './useConsoleStream.ts'

export type ConsoleProps = ConsoleStreamOptions

export interface ConsoleDieSwitcherProps {
  /** The online dies; the built-in console offers the switcher only when there are several. */
  dies: ConsoleDie[]
  activeDie: string | undefined
  onSelect: (die: string) => void
}

export interface ConsoleBarProps extends ConsoleDieSwitcherProps {
  status: ConsoleStatus
  /** The status in words. */
  statusText: string
  /** Whether the viewer may type. */
  canSend: boolean
}

export interface ConsoleOutputProps {
  /**
   * Must be attached to the element the output goes into: the stream writes its `textContent` and scroll position
   * itself, so the element has no React children.
   */
  outputRef: RefObject<HTMLPreElement>
}

export interface ConsoleInputProps {
  value: string
  onChange: (value: string) => void
  /** Sends the line; Enter in the input must call it. */
  onSubmit: () => void
  disabled: boolean
  placeholder: string
}

export const ConsoleDieSwitcher = overridable('ConsoleDieSwitcher', function ConsoleDieSwitcher({ dies, activeDie, onSelect }: ConsoleDieSwitcherProps) {
  return (
    <div role="group" aria-label="芯片切换" style={{ display: 'inline-flex', gap: 4 }}>
      {dies.map(d => (
        <button
          key={d.die}
          type="button"
          className={`console-die-btn ${activeDie === d.die ? 'active' : ''}`}
          onClick={() => onSelect(d.die)}
        >
          {d.die}
        </button>
      ))}
    </div>
  )
})

/** The line above the output: the stream's state, the die switcher and 可输入 / 只读. */
export const ConsoleBar = overridable('ConsoleBar', function ConsoleBar({ status, statusText, dies, activeDie, onSelect, canSend }: ConsoleBarProps) {
  return (
    <div className="console-bar">
      <span className="console-live" data-testid="console-status">
        <StatusDot tone={status === 'live' ? 'online' : 'other'} />
        <span>{statusText}</span>
      </span>
      <div className="console-bar-right">
        {dies.length > 1 && <ConsoleDieSwitcher dies={dies} activeDie={activeDie} onSelect={onSelect} />}
        <span>{canSend ? '可输入' : '只读'}</span>
      </div>
    </div>
  )
})

export const ConsoleOutput = overridable('ConsoleOutput', function ConsoleOutput({ outputRef }: ConsoleOutputProps) {
  return <pre ref={outputRef} className="console-output" data-testid="console-output" />
})

export const ConsoleInput = overridable('ConsoleInput', function ConsoleInput({ value, onChange, onSubmit, disabled, placeholder }: ConsoleInputProps) {
  return (
    <form
      className="console-input-row"
      onSubmit={event => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <span className="console-prompt" aria-hidden="true">&gt;</span>
      <input
        type="text"
        className="console-input"
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        aria-label="串口输入"
      />
    </form>
  )
})

export const Console = overridable('Console', function Console(props: ConsoleProps) {
  const stream = useConsoleStream(props)

  return (
    <div className="console-box">
      <ConsoleBar
        status={stream.status}
        statusText={stream.statusText}
        dies={stream.onlineDies}
        activeDie={stream.activeDie}
        onSelect={stream.selectDie}
        canSend={props.canSend}
      />
      <ConsoleOutput outputRef={stream.outputRef} />
      <ConsoleInput
        value={stream.text}
        onChange={stream.setText}
        onSubmit={stream.submit}
        disabled={stream.inputDisabled}
        placeholder={stream.inputPlaceholder}
      />
    </div>
  )
})
