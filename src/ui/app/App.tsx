/** BoardLab Web Shell: layout, routing, theme, live SSE state, toasts, confirm & identity dialogs. */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { ModuleInfo, Scan, State } from '../../shared/types.ts'
import { api, appPath } from '../api.ts'
import {
  EmptyState,
  Button,
  IconCpu,
  IconGlobe,
  IconHistory,
  IconModules,
  IconRadar,
  IconSettings,
  IconTerminal,
  Panel,
  Toasts,
  displayHolder,
  inChinese,
  type ToastItem,
} from '../components/index.ts'
import { BoardsPage, boardsFeature } from '../features/boards/index.ts'
import { DebugPage, debugFeature } from '../features/debug/index.ts'
import { HistoryPage, historyFeature } from '../features/history/index.ts'
import { ModulesPage, modulesFeature } from '../features/modules/index.ts'
import { ScanPage, scanFeature } from '../features/scan/index.ts'
import { SettingsPage, settingsFeature } from '../features/settings/index.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { ShellContext, type ConfirmOptions, type FeatureDescriptor, type SectionId } from './context.ts'
import { IdentityDialog } from './IdentityDialog.tsx'
import { ModuleRequestBanner } from './ModuleRequestBanner.tsx'
import { ModuleTabPage } from './ModuleTabPage.tsx'
import { Sidebar, type SidebarItem } from './Sidebar.tsx'
import { useTheme } from './theme.ts'
import { TopBar } from './TopBar.tsx'
import { modulesFailureNotice, refreshFailureNotice, type RefreshHealth } from './refreshError.ts'

const FEATURES: FeatureDescriptor[] = [boardsFeature, scanFeature, modulesFeature, historyFeature, settingsFeature, debugFeature]

const PAGES: Record<SectionId, ComponentType> = {
  boards: BoardsPage,
  history: HistoryPage,
  scan: ScanPage,
  modules: ModulesPage,
  settings: SettingsPage,
  debug: DebugPage,
}

function navIcon(name?: string, fallback?: ComponentType<{ size?: number }>): ReactNode {
  switch (name) {
    case 'radar': return <IconRadar size={17} />
    case 'globe': return <IconGlobe size={17} />
    case 'cpu': return <IconCpu size={17} />
    case 'history': return <IconHistory size={17} />
    case 'modules': return <IconModules size={17} />
    case 'settings': return <IconSettings size={17} />
    case 'terminal': return <IconTerminal size={17} />
    default: {
      const Icon = fallback ?? IconModules
      return <Icon size={17} />
    }
  }
}

function parseHash(): { section: SectionId, subRoute: string } {
  const raw = location.hash.replace(/^#/, '')
  const slash = raw.indexOf('/')
  const head = slash >= 0 ? raw.slice(0, slash) : raw
  const subRoute = slash >= 0 ? raw.slice(slash + 1) : ''
  if (head) return { section: head, subRoute }
  return { section: 'boards', subRoute: '' }
}

export function App() {
  const { pref: themePref, resolved: resolvedTheme, setPref: setThemePref } = useTheme()
  const [state, setState] = useState<State | null>(null)
  const [modules, setModules] = useState<ModuleInfo[]>([])
  const [route, setRoute] = useState(parseHash)
  const [connected, setConnected] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null)
  const [identityOpen, setIdentityOpen] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const youRef = useRef('')
  const healthRef = useRef<RefreshHealth>({ loaded: false, failing: false })
  const modulesHealthRef = useRef<RefreshHealth>({ loaded: false, failing: false })
  const [modulesError, setModulesError] = useState<string | null>(null)

  const toast = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random()
    setToasts(list => [...list.slice(-2), { id, text, error }])
    window.setTimeout(() => {
      setToasts(list => list.filter(item => item.id !== id))
    }, error ? 6000 : 2800)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [next, mods] = await Promise.all([
        api.state(),
        api.modules().then(res => res.modules, (error: unknown) => ({ error })),
      ])
      youRef.current = next.you
      healthRef.current = { loaded: true, failing: false }
      setState(next)
      if (Array.isArray(mods)) {
        modulesHealthRef.current = { loaded: true, failing: false }
        setModules(mods)
        setModulesError(null)
      } else {
        // Keep the last list read: an empty one would drop module tabs and console views and claim nothing is installed.
        const notice = modulesFailureNotice(mods.error, modulesHealthRef.current)
        modulesHealthRef.current = { ...modulesHealthRef.current, failing: true }
        setModulesError(notice.panel)
        if (notice.toast) toast(notice.toast, true)
      }
      setConnected(true)
      setLoadError(null)
    } catch (error) {
      setConnected(false)
      const notice = refreshFailureNotice(error, healthRef.current)
      healthRef.current = { ...healthRef.current, failing: true }
      if (notice.panel) setLoadError(notice.panel)
      if (notice.toast) toast(notice.toast, true)
    }
    setRefreshKey(key => key + 1)
  }, [toast])

  const retry = useCallback(async () => {
    setRetrying(true)
    try {
      await refresh()
    } finally {
      setRetrying(false)
    }
  }, [refresh])

  useEffect(() => {
    void refresh()
    const source = new EventSource(appPath('/api/events'))
    let timer: number | undefined
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 150)
    }
    source.addEventListener('changed', soon)
    source.addEventListener('scan', event => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as { scan?: Scan }
        if (data.scan) {
          setState(prev => (prev ? { ...prev, scan: data.scan! } : prev))
          if (data.scan.status !== 'running') soon()
          return
        }
      } catch {}
      soon()
    })
    source.addEventListener('lease-stolen', event => {
      const data = JSON.parse((event as MessageEvent).data) as { board: string, from: string, by: string, reason: string }
      if (data.from === youRef.current) {
        toast(`${data.board} 的锁被${inChinese(displayHolder(data.by).label)}抢走：${data.reason}`, true)
      }
      soon()
    })
    source.addEventListener('lease-granted', event => {
      const data = JSON.parse((event as MessageEvent).data) as { board: string, holder: string }
      if (data.holder === youRef.current) {
        toast(`轮到你了：已拿到 ${data.board} 的锁`)
      }
      soon()
    })
    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
    const tick = window.setInterval(() => void refresh(), 30_000)
    return () => {
      window.clearTimeout(timer)
      source.close()
      window.clearInterval(tick)
    }
  }, [refresh, toast])

  useEffect(() => {
    const onHash = () => setRoute(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const navigate = useCallback((section: SectionId, sub = '') => {
    const nextHash = sub ? `#${section}/${sub}` : `#${section}`
    setRoute({ section, subRoute: sub })
    if (location.hash !== nextHash) history.replaceState(null, '', nextHash)
  }, [])

  const run = useCallback(async (label: string | ((result: unknown) => string), fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    try {
      const result = await fn()
      toast(typeof label === 'function' ? label(result) : label)
      return true
    } catch (error) {
      toast((error as Error).message, true)
      return false
    } finally {
      setBusy(false)
      void refresh()
    }
  }, [refresh, toast])

  const { sidebarItems, moduleTabs } = useMemo(() => {
    const hasSlots = (state?.slots.length ?? 0) > 0
    const entries: Array<SidebarItem & { order: number }> = []
    const customTabs = new Map<string, { moduleId: string, entry: string, label: string, subtitle?: string, layout?: 'default' | 'full' }>()

    for (const feature of FEATURES) {
      if (feature.moduleContributed) continue
      if (feature.previewOnly && !state?.previewDebug) continue
      const Icon = feature.icon
      entries.push({
        id: feature.id,
        label: feature.label,
        icon: <Icon size={17} />,
        badge: state && feature.badge ? feature.badge(state) : null,
        order: feature.order,
      })
    }

    for (const mod of modules) {
      if (!mod.enabled) continue
      for (const nt of mod.manifest.ui?.navTabs ?? []) {
        if (nt.when === 'hasSlots' && !hasSlots) continue
        const feature = FEATURES.find(f => f.id === nt.key)
        if (feature) {
          if (entries.some(e => e.id === feature.id)) continue
          entries.push({
            id: feature.id,
            label: nt.label || feature.label,
            icon: navIcon(nt.icon, feature.icon),
            badge: state && feature.badge ? feature.badge(state) : null,
            order: nt.order ?? feature.order,
          })
        } else if (nt.entry && !entries.some(e => e.id === nt.key)) {
          entries.push({
            id: nt.key,
            label: nt.label || mod.manifest.name,
            icon: navIcon(nt.icon),
            badge: null,
            order: nt.order ?? 25,
          })
          customTabs.set(nt.key, {
            moduleId: mod.manifest.id,
            entry: nt.entry,
            label: nt.label || mod.manifest.name,
            subtitle: nt.subtitle,
            layout: nt.layout,
          })
        }
      }
    }

    return {
      sidebarItems: entries.sort((a, b) => a.order - b.order),
      moduleTabs: customTabs,
    }
  }, [modules, state])

  useEffect(() => {
    if (state && !sidebarItems.some(item => item.id === route.section)) {
      navigate('boards')
    }
  }, [state, sidebarItems, route.section, navigate])

  const activeModuleTab = moduleTabs.get(route.section) ?? null
  const ActivePage = PAGES[route.section] ?? BoardsPage

  return (
    <div className="shell">
      <Sidebar
        items={sidebarItems}
        activeId={route.section}
        mobileOpen={mobileNavOpen}
        onSelect={id => navigate(id)}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="workspace">
        <TopBar
          connected={connected}
          you={state?.you ?? ''}
          themePref={themePref}
          resolvedTheme={resolvedTheme}
          onThemePref={setThemePref}
          onOpenIdentity={() => setIdentityOpen(true)}
          onToggleMobileNav={() => setMobileNavOpen(open => !open)}
        />

        {!connected && state && <p className="conn-banner">与 boardd 的连接中断，正在重试…</p>}

        <main className={`main ${activeModuleTab?.layout === 'full' ? 'main-full' : ''}`.trim()}>
          {!state ? (
            <Panel>
              <EmptyState
                title={loadError ? '工作台暂时不可用' : undefined}
                description={loadError ?? '加载中…'}
                action={loadError
                  ? <Button variant="primary" disabled={retrying} onClick={() => void retry()}>{retrying ? '正在重试…' : '重试'}</Button>
                  : undefined}
              />
            </Panel>
          ) : (
            <ShellContext.Provider
              value={{
                state,
                modules,
                modulesError,
                connected,
                you: state.you,
                busy,
                refreshKey,
                subRoute: route.subRoute,
                run,
                toast,
                confirm: setConfirmOpts,
                navigate,
                refresh,
              }}
            >
              <ModuleRequestBanner />
              {activeModuleTab ? (
                <ModuleTabPage
                  moduleId={activeModuleTab.moduleId}
                  entry={activeModuleTab.entry}
                  label={activeModuleTab.label}
                  subtitle={activeModuleTab.subtitle}
                  layout={activeModuleTab.layout}
                  theme={resolvedTheme}
                  user={state.you}
                  onToast={toast}
                  onRefresh={refresh}
                />
              ) : (
                <ActivePage />
              )}
            </ShellContext.Provider>
          )}
        </main>
      </div>

      {confirmOpts && (
        <ConfirmDialog
          options={confirmOpts}
          onClose={() => setConfirmOpts(null)}
          onConfirm={() => {
            const opts = confirmOpts
            setConfirmOpts(null)
            void run(opts.toastLabel ?? `${opts.title}：完成`, opts.run)
          }}
        />
      )}

      {identityOpen && (
        <IdentityDialog
          onClose={() => setIdentityOpen(false)}
          onSaved={name => {
            toast(name ? `已改名为 ${name}` : '已恢复使用本机用户')
            void refresh()
          }}
        />
      )}

      <Toasts items={toasts} />
    </div>
  )
}
