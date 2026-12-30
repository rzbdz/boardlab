/** Keyboard helpers shared by focusable cards, rows and menus. */
import type { KeyboardEvent } from 'react'

/**
 * Enter or Space pressed on the card or row itself. Key presses on a control inside it (a button, a switch, a menu or
 * dialog rendered through a portal, whose events React still bubbles through the card) belong to that control.
 */
export function isOwnActivationKey(event: KeyboardEvent): boolean {
  return event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')
}

/**
 * The item a menu key moves to among `count` items, of which only those `usable` can take the focus: ArrowDown and
 * ArrowUp step from `current` and wrap, Home and End go to the first and last usable item. `null` for any other key
 * or when no item is usable.
 */
export function menuKeyTarget(key: string, current: number, count: number, usable: (index: number) => boolean): number | null {
  const order = Array.from({ length: count }, (_, index) => index).filter(usable)
  if (order.length === 0) return null
  if (key === 'Home') return order[0]!
  if (key === 'End') return order.at(-1)!
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null
  const at = order.indexOf(current)
  if (at < 0) return key === 'ArrowDown' ? order[0]! : order.at(-1)!
  const step = key === 'ArrowDown' ? 1 : -1
  return order[(at + step + order.length) % order.length]!
}
