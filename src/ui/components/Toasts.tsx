import { overridable } from '../frontend/overridable.tsx'
/** Toast notification stack. */

export interface ToastItem {
  id: number
  text: string
  error: boolean
}

export interface ToastProps {
  item: ToastItem
}

/** One message; the stack around it announces it, so an override needs no live region of its own. */
export const Toast = overridable('Toast', function Toast({ item }: ToastProps) {
  return (
    <div className={`toast ${item.error ? 'error' : ''}`.trim()}>
      {item.text}
    </div>
  )
})

export const Toasts = overridable('Toasts', function Toasts({ items }: { items: ToastItem[] }) {
  if (!items.length) return null
  return (
    <div className="toast-wrap" role="status" aria-live="polite">
      {items.map(item => <Toast key={item.id} item={item} />)}
    </div>
  )
})
