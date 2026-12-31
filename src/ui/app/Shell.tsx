/** The frame around the pages: navigation, the top bar, the connection banner and the main area. */
import { useState, type ReactNode } from 'react'
import { Button, EmptyState, Panel } from '../components/index.ts'
import { overridable } from '../frontend/overridable.tsx'
import type { SectionId } from './context.ts'
import { Sidebar, type SidebarItem } from './Sidebar.tsx'
import type { ResolvedTheme, ThemePref } from './theme.ts'
import { TopBar } from './TopBar.tsx'

export interface NavItem extends SidebarItem {
  /** The section on screen. */
  active: boolean
}

export interface ShellProps {
  /** The sections in order, with their icon and badge. */
  nav: NavItem[]
  onNavigate: (id: SectionId) => void
  /** Whether the page is connected to boardd. */
  connected: boolean
  /** Whether boardd's state has been read at least once; until then `children` is empty. */
  loaded: boolean
  /** Why the first read failed, while it has; null while loading. */
  loadError: string | null
  retrying: boolean
  onRetry: () => void
  /** The holder the page acts as, empty until known. */
  user: string
  onOpenIdentity: () => void
  themePref: ThemePref
  resolvedTheme: ResolvedTheme
  onThemePref: (pref: ThemePref) => void
  /** `full` for a module tab that takes the whole main area. */
  layout: 'default' | 'full'
  /** The active page or module tab, inside the shell context. */
  children?: ReactNode
}

/** The panel in the main area until boardd's state has been read: loading, or why it failed with 重试. */
export const ShellStatus = overridable('ShellStatus', function ShellStatus({ loadError, retrying, onRetry }: {
  loadError: string | null
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <Panel>
      <EmptyState
        title={loadError ? '工作台暂时不可用' : undefined}
        description={loadError ?? '加载中…'}
        action={loadError
          ? <Button variant="primary" disabled={retrying} onClick={onRetry}>{retrying ? '正在重试…' : '重试'}</Button>
          : undefined}
      />
    </Panel>
  )
})

export const Shell = overridable('Shell', function Shell(props: ShellProps) {
  const { nav, onNavigate, connected, loaded, user, layout, children } = props
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  return (
    <div className="shell">
      <Sidebar
        items={nav}
        activeId={nav.find(item => item.active)?.id ?? ''}
        mobileOpen={mobileNavOpen}
        onSelect={onNavigate}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="workspace">
        <TopBar
          connected={connected}
          you={user}
          themePref={props.themePref}
          resolvedTheme={props.resolvedTheme}
          onThemePref={props.onThemePref}
          onOpenIdentity={props.onOpenIdentity}
          onToggleMobileNav={() => setMobileNavOpen(open => !open)}
        />

        {!connected && loaded && <p className="conn-banner">与 boardd 的连接中断，正在重试…</p>}

        <main className={`main ${layout === 'full' ? 'main-full' : ''}`.trim()}>
          {loaded ? children : <ShellStatus loadError={props.loadError} retrying={props.retrying} onRetry={props.onRetry} />}
        </main>
      </div>
    </div>
  )
})
