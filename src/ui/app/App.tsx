/** BoardLab Web Shell: state, live SSE updates, routing, theme, toasts, confirm & identity dialogs. The frame is `Shell`. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModuleInfo, Scan, State } from '../../shared/types.ts'
import { api, appPath } from '../api.ts'
import { Toasts, displayHolder, inChinese, type ToastItem } from '../components/index.ts'
import { leaveIfGone, type ActiveFrontend } from '../frontend/active.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { ShellContext, type ConfirmOptions, type SectionId } from './context.ts'
import { IdentityDialog } from './IdentityDialog.tsx'
import { ModuleRequestBanner } from './ModuleRequestBanner.tsx'
import { ModuleTabPage } from './ModuleTabPage.tsx'
import { buildNavigation, PAGES, parseHash } from './navigation.tsx'
import { Shell } from './Shell.tsx'
import { useTheme } from './theme.ts'
import { modulesFailureNotice, refreshFailureNotice, type RefreshHealth } from './refreshError.ts'

export function App({ frontend = null, notice = null }: {
  /** The version 2 frontend in use, null for BoardLab's own page. */
  frontend?: ActiveFrontend | null
  /** Why the page did not open the frontend asked for, shown once as a toast. */
  notice?: string | null
}) {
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
        if (leaveIfGone(frontend, mods)) return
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
  }, [frontend, toast])

  useEffect(() => {
    if (notice) toast(notice, true)
  }, [notice, toast])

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

  const { items: sidebarItems, moduleTabs } = useMemo(() => buildNavigation(state, modules), [modules, state])

  useEffect(() => {
    if (state && !sidebarItems.some(item => item.id === route.section)) {
      navigate('boards')
    }
  }, [state, sidebarItems, route.section, navigate])

  const activeModuleTab = moduleTabs.get(route.section) ?? null
  const ActivePage = PAGES[route.section] ?? PAGES.boards!

  return (
    <>
      <Shell
        nav={sidebarItems.map(item => ({ ...item, active: item.id === route.section }))}
        onNavigate={id => navigate(id)}
        connected={connected}
        loaded={state !== null}
        loadError={loadError}
        retrying={retrying}
        onRetry={() => void retry()}
        user={state?.you ?? ''}
        onOpenIdentity={() => setIdentityOpen(true)}
        themePref={themePref}
        resolvedTheme={resolvedTheme}
        onThemePref={setThemePref}
        layout={activeModuleTab?.layout === 'full' ? 'full' : 'default'}
      >
        {state && (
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
              frontend: frontend?.id ?? null,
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
      </Shell>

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
    </>
  )
}
