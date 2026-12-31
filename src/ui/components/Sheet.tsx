/** Right inset Sheet with optional header menu and segmented control. */
import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button.tsx'
import { IconMore, IconX } from './icons.tsx'
import { Menu, type MenuItem } from './Menu.tsx'
import { Segmented, type SegmentedOption } from './Segmented.tsx'
import { useEscape } from './useEscape.ts'
import { useReturnFocus } from './useReturnFocus.ts'
import { overridable } from '../frontend/overridable.tsx'

export const Sheet = overridable('Sheet', function Sheet<T extends string = string>({
  title,
  subtitle,
  menuItems,
  tabs,
  activeTab,
  onTabChange,
  consoleMode = false,
  onClose,
  children,
}: {
  title: string
  subtitle?: string
  menuItems?: MenuItem[]
  tabs?: Array<SegmentedOption<T>>
  activeTab?: T
  onTabChange?: (tab: T) => void
  consoleMode?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const panelRef = useRef<HTMLElement>(null)
  useEscape(onClose)
  useReturnFocus(panelRef)

  return createPortal(
    <>
      <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
      <aside ref={panelRef} tabIndex={-1} className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <header className="sheet-header">
          <div>
            <h2 className="sheet-title">{title}</h2>
            {subtitle && <p className="sheet-sub">{subtitle}</p>}
          </div>
          <div className="sheet-head-actions">
            {menuItems && menuItems.length > 0 && (
              <Menu
                items={menuItems}
                trigger={({ toggle, ref }) => (
                  <button
                    ref={ref}
                    type="button"
                    className="icon-btn"
                    aria-label="更多操作"
                    onClick={toggle}
                  >
                    <IconMore size={17} />
                  </button>
                )}
              />
            )}
            <IconButton label="关闭" onClick={onClose}>
              <IconX size={17} />
            </IconButton>
          </div>
        </header>

        {tabs && activeTab && onTabChange && (
          <div className="sheet-tabs">
            <Segmented
              label={`${title} 视图`}
              options={tabs}
              value={activeTab}
              onChange={onTabChange}
              fullWidth
            />
          </div>
        )}

        <div className={`sheet-body ${consoleMode ? 'console-mode' : ''}`.trim()}>
          {children}
        </div>
      </aside>
    </>,
    document.body,
  )
})
