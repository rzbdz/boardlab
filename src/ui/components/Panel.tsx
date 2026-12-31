/** Panel, GroupedList and Row building blocks. */
import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import { isOwnActivationKey } from './keys.ts'
import { overridable } from '../frontend/overridable.tsx'

export interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  padded?: boolean
  children: ReactNode
}

export const Panel = overridable('Panel', function Panel({ padded = false, className = '', children, ...rest }: PanelProps) {
  return (
    <div className={`panel ${padded ? 'panel-pad' : ''} ${className}`.trim()} {...rest}>
      {children}
    </div>
  )
})

export const GroupedList = overridable('GroupedList', function GroupedList({ children, className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`grouped-list ${className}`.trim()} {...rest}>
      {children}
    </div>
  )
})

export interface RowProps extends HTMLAttributes<HTMLDivElement> {
  interactive?: boolean
  onActivate?: () => void
  children: ReactNode
}

export const Row = overridable('Row', function Row({ interactive = false, onActivate, className = '', onClick, onKeyDown, children, ...rest }: RowProps) {
  const clickable = interactive || !!onActivate
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (!event.defaultPrevented && onActivate && isOwnActivationKey(event)) {
      event.preventDefault()
      onActivate()
    }
  }
  return (
    <div
      className={`grouped-row ${clickable ? 'interactive' : ''} ${className}`.trim()}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={event => {
        onClick?.(event)
        if (!event.defaultPrevented) onActivate?.()
      }}
      onKeyDown={clickable ? handleKeyDown : onKeyDown}
      {...rest}
    >
      {children}
    </div>
  )
})
