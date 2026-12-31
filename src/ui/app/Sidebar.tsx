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

/** The mark and name at the top of the sidebar. */
export const SidebarBrand = overridable('SidebarBrand', function SidebarBrand() {
  return (
    <div className="brand">
      <span className="brand-mark"><IconCpu size={16} /></span>
      <span className="brand-name">BoardLab</span>
    </div>
  )
})

export interface SidebarNavItemProps {
  /** The section, its icon and its count. */
  item: SidebarItem
  /** Whether it is the section on screen. */
  active: boolean
  /** Opens the section and closes the drawer on a narrow screen. */
  onSelect: () => void
}

/** One section in the sidebar, with its count when there is one. */
export const SidebarNavItem = overridable('SidebarNavItem', function SidebarNavItem({ item, active, onSelect }: SidebarNavItemProps) {
  return (
    <button
      type="button"
      className={`nav-item ${active ? 'active' : ''}`.trim()}
      aria-current={active ? 'page' : undefined}
      onClick={onSelect}
    >
      {item.icon}
      <span>{item.label}</span>
      {item.badge !== null && item.badge > 0 && (
        <span className="nav-count">{item.badge}</span>
      )}
    </button>
  )
})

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
        <SidebarBrand />

        <nav className="nav-list" aria-label="页面">
          {items.map(item => (
            <SidebarNavItem
              key={item.id}
              item={item}
              active={item.id === activeId}
              onSelect={() => {
                onCloseMobile()
                onSelect(item.id)
              }}
            />
          ))}
        </nav>
      </aside>
    </>
  )
})
