/** Seamless host frame for module-contributed custom sidebar tabs (served from /api/modules/:id/ui/*). */
import { useEffect, useRef } from 'react'

export function ModuleTabPage({
  moduleId,
  entry,
  label,
  subtitle,
  theme,
  onToast,
  onRefresh,
}: {
  moduleId: string
  entry: string
  label: string
  subtitle?: string
  theme: 'light' | 'dark'
  onToast: (text: string, error?: boolean) => void
  onRefresh: () => Promise<void>
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const relEntry = entry.replace(/^\/+/, '').replace(/^ui\//, '') || 'index.html'
  const src = `/api/modules/${encodeURIComponent(moduleId)}/ui/${relEntry}?theme=${theme}`

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
  }, [theme])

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
        className="module-tab-frame"
        src={src}
        title={label}
        onLoad={() => {
          frameRef.current?.contentWindow?.postMessage({ type: 'boardlab:theme', theme }, window.location.origin)
        }}
      />
    </div>
  )
}
