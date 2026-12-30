/** Keyboard helpers shared by focusable cards and rows. */
import type { KeyboardEvent } from 'react'

/**
 * Enter or Space pressed on the card or row itself. Key presses on a control inside it (a button, a switch, a menu or
 * dialog rendered through a portal, whose events React still bubbles through the card) belong to that control.
 */
export function isOwnActivationKey(event: KeyboardEvent): boolean {
  return event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')
}
