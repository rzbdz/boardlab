/** The frame of a module's sidebar tab: its address, the context it is sent, and the messages it may send back. */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { appPath, workbenchRoot } from '../api.ts'
import { moduleContext } from './moduleContext.ts'

export interface ModuleTabFrameOptions {
  moduleId: string
  /** The page in the module's `ui/` directory. */
  entry: string
  theme: 'light' | 'dark'
  user: string
  onToast: (text: string, error?: boolean) => void
  onRefresh: () => Promise<void>
}

export interface ModuleTabFrameModel {
  /** Whether the frame has loaded its page; until then the page keeps it hidden. */
  ready: boolean
  /** Spread onto the `<iframe>`: its ref, address and load handler. */
  frame: {
    ref: RefObject<HTMLIFrameElement>
    src: string
    onLoad: () => void
  }
}

/**
 * Hosts a module page in an iframe of any layout: sends it the theme, the user and the base path when it loads and
 * when they change, and answers its `boardlab:toast` and `boardlab:refresh` messages. A module view never gets a
 * lease token.
 */
export function useModuleTabFrame({ moduleId, entry, theme, user, onToast, onRefresh }: ModuleTabFrameOptions): ModuleTabFrameModel {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const initialThemeRef = useRef(theme)
  const relEntry = entry.replace(/^\/+/, '').replace(/^ui\//, '') || 'index.html'
  const basePath = workbenchRoot()
  const src = appPath(`/api/modules/${encodeURIComponent(moduleId)}/ui/${relEntry}?theme=${initialThemeRef.current}`)
  const [loadedSrc, setLoadedSrc] = useState('')
  const sendContext = () => {
    frameRef.current?.contentWindow?.postMessage(moduleContext(theme, user, basePath), window.location.origin)
    frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
  }

  useEffect(() => {
    sendContext()
  }, [theme, user])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'boardlab:toast' && typeof data.text === 'string') {
        onToast(data.text, Boolean(data.error))
      } else if (data.type === 'boardlab:refresh') {
        void onRefresh()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onToast, onRefresh])

  return {
    ready: loadedSrc === src,
    frame: {
      ref: frameRef,
      src,
      onLoad: () => {
        setLoadedSrc(src)
        sendContext()
      },
    },
  }
}
