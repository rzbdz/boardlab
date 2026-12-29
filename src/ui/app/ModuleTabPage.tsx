/** Seamless host frame for module-contributed custom sidebar tabs (served from /api/modules/:id/ui/*). */
import { useEffect, useRef, useState } from 'react'
import { appPath } from '../api.ts'

export function ModuleTabPage({
  moduleId,
  entry,
  label,
  subtitle,
  layout = 'default',
  theme,
  onToast,
  onRefresh,
}: {
  moduleId: string
  entry: string
  label: string
  subtitle?: string
  layout?: 'default' | 'full'
  theme: 'light' | 'dark'
  onToast: (text: string, error?: boolean) => void
  onRefresh: () => Promise<void>
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const initialThemeRef = useRef(theme)
  const relEntry = entry.replace(/^\/+/, '').replace(/^ui\//, '') || 'index.html'
  const src = appPath(`/api/modules/${encodeURIComponent(moduleId)}/ui/${relEntry}?theme=${initialThemeRef.current}`)
  const [loadedSrc, setLoadedSrc] = useState('')
  const ready = loadedSrc === src

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
  }, [theme])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (event.source !== frameRef.current?.contentWindow) return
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

  if (layout === 'full') {
    return (
      <div className="module-tab-full">
        <iframe
          ref={frameRef}
          className={`module-tab-frame is-full ${ready ? 'is-ready' : ''}`.trim()}
          src={src}
          title={label}
          onLoad={() => {
            setLoadedSrc(src)
            frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
          }}
        />
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">{label}</h1>
          {subtitle && <span className="page-sub">{subtitle}</span>}
        </div>
      </div>
      <iframe
        ref={frameRef}
        className={`module-tab-frame ${ready ? 'is-ready' : ''}`.trim()}
        src={src}
        title={label}
        onLoad={() => {
          setLoadedSrc(src)
          frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
        }}
      />
    </div>
  )
}
