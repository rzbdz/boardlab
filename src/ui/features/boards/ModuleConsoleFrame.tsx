/** Seamless host frame for the active `category: "console"` module workbench UI. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { appPath, identity } from '../../api.ts'
import { overridable } from '../../frontend/overridable.tsx'

function readDocumentTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/**
 * Hands an Escape the module view left alone to the host page, where `useEscape` gives it to the overlay opened last.
 * Listening in the bubble phase on the frame's window runs after the view's own handlers; a view that uses Escape
 * itself (a terminal sending it to the board) calls `preventDefault()` and keeps it. Returns the detach function,
 * or null when the frame's window cannot be reached.
 */
function forwardUnhandledEscape(win: Window): (() => void) | null {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: event.code, bubbles: true, cancelable: true }))
  }
  try {
    win.addEventListener('keydown', onKeyDown)
  } catch {
    return null
  }
  return () => {
    try { win.removeEventListener('keydown', onKeyDown) } catch { /* the frame is gone */ }
  }
}

export const ModuleConsoleFrame = overridable('ModuleConsoleFrame', function ModuleConsoleFrame({
  moduleId,
  entry,
  label,
  board,
  canSend,
  onToast,
  onRefresh,
}: {
  moduleId: string
  entry: string
  label: string
  board: Board
  canSend: boolean
  onToast: (text: string, error?: boolean) => void
  onRefresh: () => Promise<void>
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [theme, setTheme] = useState<'light' | 'dark'>(readDocumentTheme)
  const initialThemeRef = useRef(theme)

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readDocumentTheme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  const postContext = useCallback(() => {
    const win = frameRef.current?.contentWindow
    if (!win) return
    const payload = {
      type: 'boardlab:console-context',
      board,
      dies: board.chips.map(c => ({ die: c.die, online: c.online })),
      canSend,
      user: identity.get(),
      theme,
    }
    win.postMessage(payload, window.location.origin)
    win.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
  }, [board, canSend, theme])

  useEffect(() => {
    postContext()
  }, [postContext])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'boardlab:toast' && typeof data.text === 'string') {
        onToast(data.text, Boolean(data.error))
      } else if (data.type === 'boardlab:refresh') {
        void onRefresh()
      } else if (data.type === 'boardlab:console-ready') {
        postContext()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onToast, onRefresh, postContext])

  const relEntry = entry.replace(/^\/+/, '').replace(/^ui\//, '') || 'index.html'
  const q = new URLSearchParams({ board: board.name, theme: initialThemeRef.current })
  const src = appPath(`/api/modules/${encodeURIComponent(moduleId)}/ui/${relEntry}?${q.toString()}`)
  const [loadedSrc, setLoadedSrc] = useState('')
  const ready = loadedSrc === src

  const detachKeysRef = useRef<(() => void) | null>(null)
  const listenForKeys = () => {
    detachKeysRef.current?.()
    detachKeysRef.current = null
    let win: Window | null = null
    try { win = frameRef.current?.contentWindow ?? null } catch { win = null }
    if (win) detachKeysRef.current = forwardUnhandledEscape(win)
  }
  useEffect(() => () => {
    detachKeysRef.current?.()
    detachKeysRef.current = null
  }, [])

  return (
    <div className="board-console-host">
      <iframe
        ref={frameRef}
        key={`${moduleId}:${board.name}`}
        className={`board-console-frame ${ready ? 'is-ready' : ''}`.trim()}
        src={src}
        title={`${board.name} ${label}`}
        onLoad={() => {
          setLoadedSrc(src)
          listenForKeys()
          postContext()
        }}
      />
    </div>
  )
})
