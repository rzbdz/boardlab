/** One Escape handler for every open overlay: the menu, dialog or sheet opened last closes, one per key press. */
import { useLayoutEffect, useRef } from 'react'

type Handler = { current: () => void }

const stack: Handler[] = []

/**
 * Listens on the window in the capture phase, before the page and React see the key, so the order does not depend
 * on where each overlay would have listened. An Escape that cancels an input method composition is left alone.
 */
function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  const top = stack.at(-1)
  if (!top) return
  event.stopPropagation()
  top.current()
}

/**
 * Calls `onEscape` on Escape while `active`, if no overlay activated later is still open. The position in the stack
 * is taken when it becomes active; a new callback on a later render keeps it.
 */
export function useEscape(onEscape: () => void, active = true): void {
  const latest = useRef(onEscape)
  useLayoutEffect(() => { latest.current = onEscape })
  useLayoutEffect(() => {
    if (!active) return
    if (stack.length === 0) window.addEventListener('keydown', onKeyDown, true)
    stack.push(latest)
    return () => {
      stack.splice(stack.lastIndexOf(latest), 1)
      if (stack.length === 0) window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [active])
}
