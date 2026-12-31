/** Slim top status bar: mobile menu, boardd online dot, light/dark switch, user menu. */
import { Avatar, IconMenu, IconMoon, IconSun, Menu, StatusDot, shortHolder } from '../components/index.ts'
import type { ResolvedTheme, ThemePref } from './theme.ts'
import { overridable } from '../frontend/overridable.tsx'

export interface TopBarStatusProps {
  /** Whether the page is connected to boardd. */
  connected: boolean
}

/** Whether boardd is connected, as a dot and words. */
export const TopBarStatus = overridable('TopBarStatus', function TopBarStatus({ connected }: TopBarStatusProps) {
  return (
    <div
      className={`daemon-status ${connected ? '' : 'offline'}`.trim()}
      title={connected ? 'boardd 守护进程已连接' : '与 boardd 的连接已断开'}
    >
      <StatusDot tone={connected ? 'online' : 'offline'} />
      <span className="daemon-text">{connected ? 'boardd 在线' : 'boardd 断开'}</span>
    </div>
  )
})

export interface TopBarThemeSwitchProps {
  /** The theme on screen. */
  resolvedTheme: ResolvedTheme
  onThemePref: (pref: ThemePref) => void
}

/** The light and dark buttons. */
export const TopBarThemeSwitch = overridable('TopBarThemeSwitch', function TopBarThemeSwitch({ resolvedTheme, onThemePref }: TopBarThemeSwitchProps) {
  return (
    <div className="theme-switch" role="group" aria-label="切换主题">
      <button
        type="button"
        className={resolvedTheme === 'light' ? 'active' : ''}
        onClick={() => onThemePref('light')}
        aria-pressed={resolvedTheme === 'light'}
        aria-label="浅色模式"
        title="浅色模式"
        data-testid="theme-light"
      >
        <IconSun size={13} />
      </button>
      <button
        type="button"
        className={resolvedTheme === 'dark' ? 'active' : ''}
        onClick={() => onThemePref('dark')}
        aria-pressed={resolvedTheme === 'dark'}
        aria-label="深色模式"
        title="深色模式"
        data-testid="theme-dark"
      >
        <IconMoon size={13} />
      </button>
    </div>
  )
})

export interface TopBarUserMenuProps {
  /** The holder the page acts as, empty until known. */
  you: string
  /** The theme chosen, `system` included. */
  themePref: ThemePref
  onThemePref: (pref: ThemePref) => void
  /** Opens 换个名字. */
  onOpenIdentity: () => void
}

/** The user's name and avatar, with a menu for 换个名字 and the theme. */
export const TopBarUserMenu = overridable('TopBarUserMenu', function TopBarUserMenu({ you, themePref, onThemePref, onOpenIdentity }: TopBarUserMenuProps) {
  const displayName = you ? shortHolder(you) : '…'
  return (
    <Menu
      items={[
        { label: '换个名字', onSelect: onOpenIdentity },
        { kind: 'separator' },
        { kind: 'section', label: '外观' },
        { label: '跟随系统', checked: themePref === 'system', onSelect: () => onThemePref('system') },
        { label: '浅色', checked: themePref === 'light', onSelect: () => onThemePref('light') },
        { label: '深色', checked: themePref === 'dark', onSelect: () => onThemePref('dark') },
      ]}
      trigger={({ toggle, ref }) => (
        <button
          ref={ref}
          type="button"
          className="user-btn"
          aria-label="用户菜单"
          data-testid="identity"
          onClick={toggle}
        >
          <Avatar name={displayName} />
          <span className="user-name">{displayName}</span>
        </button>
      )}
    />
  )
})

export const TopBar = overridable('TopBar', function TopBar({
  connected,
  you,
  themePref,
  resolvedTheme,
  onThemePref,
  onOpenIdentity,
  onToggleMobileNav,
}: {
  connected: boolean
  you: string
  themePref: ThemePref
  resolvedTheme: ResolvedTheme
  onThemePref: (pref: ThemePref) => void
  onOpenIdentity: () => void
  onToggleMobileNav: () => void
}) {
  return (
    <header className="topbar" aria-label="全局状态与操作">
      <div className="topbar-left">
        <button
          type="button"
          className="mobile-menu-btn"
          aria-label="打开导航"
          onClick={onToggleMobileNav}
        >
          <IconMenu size={18} />
        </button>
        <span className="mobile-brand">BoardLab</span>
      </div>

      <div className="topbar-utils">
        <TopBarStatus connected={connected} />

        <span className="topbar-sep" aria-hidden="true" />

        <TopBarThemeSwitch resolvedTheme={resolvedTheme} onThemePref={onThemePref} />

        <span className="topbar-sep" aria-hidden="true" />

        <TopBarUserMenu you={you} themePref={themePref} onThemePref={onThemePref} onOpenIdentity={onOpenIdentity} />
      </div>
    </header>
  )
})
