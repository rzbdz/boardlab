/** Centered modal Dialog for prompts, confirmations and pickers. */
import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button.tsx'
import { IconX } from './icons.tsx'
import { useEscape } from './useEscape.ts'
import { useReturnFocus } from './useReturnFocus.ts'
import { overridable } from '../frontend/overridable.tsx'

export interface DialogHeaderProps {
  title: string
  description?: string
  /** Closes the dialog; Escape and a click outside it close it as well, whatever the header shows. */
  onClose: () => void
}

export const DialogHeader = overridable('DialogHeader', function DialogHeader({ title, description, onClose }: DialogHeaderProps) {
  return (
    <div className="modal-head">
      <div>
        <h2 className="modal-title">{title}</h2>
        {description && <p className="modal-desc">{description}</p>}
      </div>
      <IconButton label="关闭" onClick={onClose}>
        <IconX size={16} />
      </IconButton>
    </div>
  )
})

export const Dialog = overridable('Dialog', function Dialog({
  title,
  description,
  size = 'sm',
  onClose,
  actions,
  children,
}: {
  title: string
  description?: string
  size?: 'sm' | 'md' | 'lg'
  onClose: () => void
  actions: ReactNode
  children?: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  useEscape(onClose)
  useReturnFocus(panelRef)

  const sizeClass = size === 'sm' ? '' : `modal-${size}`

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div ref={panelRef} tabIndex={-1} className={`modal-card ${sizeClass}`.trim()} role="dialog" aria-modal="true" aria-label={title}>
        <DialogHeader title={title} description={description} onClose={onClose} />
        {children}
        <div className="modal-actions">{actions}</div>
      </div>
    </div>,
    document.body,
  )
})
