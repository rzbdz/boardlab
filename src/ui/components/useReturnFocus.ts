/** Focus for a modal overlay: taken when it opens, given back to what had it when it closes. */
import { useLayoutEffect, useState, type RefObject } from 'react'

const openPanels = new Set<HTMLElement>()

/**
 * What to give the focus back to, best first: the element that has it now, then its ancestors that can take the focus
 * (the card around a button). Taken while the overlay renders for the first time, because an `autoFocus` control in
 * it takes the focus when it is committed, before any effect runs.
 */
function returnTargets(): HTMLElement[] {
  const active = document.activeElement as HTMLElement | null
  const targets: HTMLElement[] = []
  for (let el = active; el && el !== document.body; el = el.parentElement) {
    if (el === active || el.hasAttribute('tabindex')) targets.push(el)
  }
  return targets
}

function focusFirst(targets: HTMLElement[]): void {
  for (const el of targets) {
    if (!document.contains(el) || el.hasAttribute('disabled')) continue
    el.focus({ preventScroll: true })
    if (document.activeElement === el) return
  }
}

/**
 * Gives `panel` the focus when it opens unless a control in it already took it, and on closing gives it back to the
 * control that had it before, or the nearest ancestor that can take it when that control is gone or disabled. If the
 * focus has meanwhile moved somewhere outside every open overlay, it stays there. The panel needs `tabIndex={-1}`.
 */
export function useReturnFocus(panel: RefObject<HTMLElement | null>): void {
  const [targets] = useState(returnTargets)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    openPanels.add(el)
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true })
    return () => {
      const active = document.activeElement
      const ours = !active || active === document.body || [...openPanels].some(open => open.contains(active))
      openPanels.delete(el)
      if (!ours) return
      // After the commit that closes the overlay: whatever else it removes or disables is settled by then, and an
      // overlay closing in the same commit that has already placed the focus keeps it.
      queueMicrotask(() => {
        const now = document.activeElement
        if (!now || now === document.body || !document.contains(now)) focusFirst(targets)
      })
    }
  }, [])
}
