/** Popover Menu component for `⋯` actions and filter pull-downs. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { menuKeyTarget } from './keys.ts'
import { useEscape } from './useEscape.ts'
import { overridable } from '../frontend/overridable.tsx'

export type MenuItem =
  | { kind?: 'item', label: string, onSelect: () => void, danger?: boolean, checked?: boolean, disabled?: boolean, title?: string }
  | { kind: 'separator' }
  | { kind: 'section', label: string }

/** An item that does something when chosen. */
export type MenuAction = Extract<MenuItem, { onSelect: () => void }>

export interface MenuOptionProps {
  item: MenuAction
  /**
   * Must be attached to the element that takes the focus, which must keep `role="menuitem"`, stay focusable and be
   * disabled with `item.disabled`: the menu moves the focus between items with the arrow keys, Home and End through it.
   */
  itemRef: (el: HTMLButtonElement | null) => void
  /** Closes the menu, gives the focus back to the trigger and runs `item.onSelect`; call it instead of `item.onSelect`. */
  onChoose: () => void
}

export interface MenuSectionLabelProps {
  label: string
}

export const MenuOption = overridable('MenuOption', function MenuOption({ item, itemRef, onChoose }: MenuOptionProps) {
  return (
    <button
      ref={itemRef}
      type="button"
      role="menuitem"
      className={`menu-item ${item.danger ? 'danger' : ''}`.trim()}
      disabled={item.disabled}
      title={item.title}
      onClick={onChoose}
    >
      <span>{item.label}</span>
      {item.checked && <span className="menu-check">✓</span>}
    </button>
  )
})

/** The heading of a group of items, such as 按类型. */
export const MenuSectionLabel = overridable('MenuSectionLabel', function MenuSectionLabel({ label }: MenuSectionLabelProps) {
  return <div className="menu-section">{label}</div>
})

/** The trigger announces the menu it opens; set here so every caller's trigger gets it. */
function describeTrigger(el: HTMLElement, open: boolean, menuId: string): void {
  el.setAttribute('aria-haspopup', 'menu')
  el.setAttribute('aria-expanded', String(open))
  if (open) el.setAttribute('aria-controls', menuId)
  else el.removeAttribute('aria-controls')
}

export const Menu = overridable('Menu', function Menu({
  items,
  trigger,
  align = 'end',
}: {
  items: MenuItem[]
  trigger: (props: { open: boolean, toggle: () => void, ref: (el: HTMLElement | null) => void }) => ReactNode
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const anchorRef = useRef<HTMLElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  // The first item takes the focus once per opening; a refresh of the items while open must not pull it back.
  const focusedOnOpen = useRef(false)
  const [pos, setPos] = useState<{ top: number, left: number } | null>(null)

  const usable = (index: number) => {
    const item = items[index]
    return !!item && item.kind !== 'separator' && item.kind !== 'section' && !item.disabled && !!itemRefs.current[index]
  }

  // Closing by key or by choosing an item hands the focus back to the trigger; a click outside keeps it where it went.
  const closeToTrigger = () => {
    setOpen(false)
    anchorRef.current?.focus({ preventScroll: true })
  }

  useEscape(closeToTrigger, open)

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !menuRef.current) return
    const rect = anchorRef.current.getBoundingClientRect()
    const mw = menuRef.current.offsetWidth
    const mh = menuRef.current.offsetHeight
    const rawLeft = align === 'end' ? rect.right - mw : rect.left
    const left = Math.min(Math.max(12, rawLeft), window.innerWidth - mw - 12)
    const top = rect.bottom + 6 + mh > window.innerHeight
      ? Math.max(12, rect.top - mh - 6)
      : rect.bottom + 6
    setPos({ top, left })
  }, [open, align, items.length])

  useEffect(() => {
    if (!open) { focusedOnOpen.current = false; return }
    if (!pos || focusedOnOpen.current) return
    focusedOnOpen.current = true
    const first = menuKeyTarget('Home', -1, items.length, usable)
    if (first !== null) itemRefs.current[first]?.focus({ preventScroll: true })
  }, [open, pos])

  useEffect(() => {
    if (!open) { setPos(null); return }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      setOpen(false)
    }
    const onScroll = () => setOpen(false)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('resize', onScroll)
    }
  }, [open])

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      // Leave the default action alone: from the trigger, Tab moves on to the control after it.
      closeToTrigger()
      return
    }
    const current = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement)
    const next = menuKeyTarget(event.key, current, items.length, usable)
    if (next === null) return
    // React bubbles portal events through the trigger's ancestors, such as a focusable card.
    event.preventDefault()
    event.stopPropagation()
    itemRefs.current[next]?.focus({ preventScroll: true })
  }

  return (
    <>
      {trigger({
        open,
        toggle: () => setOpen(prev => !prev),
        ref: node => {
          anchorRef.current = node
          if (node) describeTrigger(node, open, menuId)
        },
      })}
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="popover-menu"
          role="menu"
          style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
          onClick={event => event.stopPropagation()}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => {
            if (item.kind === 'separator') return <div key={`sep-${index}`} className="menu-sep" role="separator" />
            if (item.kind === 'section') return <MenuSectionLabel key={`sec-${index}`} label={item.label} />
            return (
              <MenuOption
                key={`${item.label}-${index}`}
                item={item}
                itemRef={el => { itemRefs.current[index] = el }}
                onChoose={() => {
                  closeToTrigger()
                  item.onSelect()
                }}
              />
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
})
