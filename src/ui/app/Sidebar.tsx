/** Left 240px flush sidebar with brand mark and section navigation. */
import type { ReactNode } from 'react'
import { IconCpu } from '../components/index.ts'
import type { SectionId } from './context.ts'
import { overridable } from '../frontend/overridable.tsx'

export interface SidebarItem {
  id: SectionId
  label: string
  icon: ReactNode
  badge: number | null
}

export const Sidebar = overridable('Sidebar', function Sidebar({
  items,
  activeId,
  mobileOpen,
  onSelect,
  onCloseMobile,
}: {
  items: SidebarItem[]
  activeId: SectionId
  mobileOpen: boolean
  onSelect: (id: SectionId) => void
  onCloseMobile: () => void
}) {
  return (
    <>
      <div
        className={`drawer-scrim ${mobileOpen ? 'open' : ''}`.trim()}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`.trim()} aria-label="主导航">
        <div className="brand">
          <span className="brand-mark"><IconCpu size={16} /></span>
          <span className="brand-name">BoardLab</span>
        </div>

        <nav className="nav-list" aria-label="页面">
          {items.map(item => {
            const active = item.id === activeId
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${active ? 'active' : ''}`.trim()}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  onCloseMobile()
                  onSelect(item.id)
                }}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge !== null && item.badge > 0 && (
                  <span className="nav-count">{item.badge}</span>
                )}
              </button>
            )
          })}
        </nav>
      </aside>
    </>
  )
})
