/** Seamless host frame for module-contributed custom sidebar tabs (served from /api/modules/:id/ui/*). */
import { overridable } from '../frontend/overridable.tsx'
import { useModuleTabFrame } from './useModuleTabFrame.ts'

export interface ModuleTabHeaderProps {
  /** The tab's name. */
  label: string
  subtitle?: string
}

/** The title of a module tab above its frame. */
export const ModuleTabHeader = overridable('ModuleTabHeader', function ModuleTabHeader({ label, subtitle }: ModuleTabHeaderProps) {
  return (
    <div className="page-header">
      <div className="page-title-group">
        <h1 className="page-title">{label}</h1>
        {subtitle && <span className="page-sub">{subtitle}</span>}
      </div>
    </div>
  )
})

export const ModuleTabPage = overridable('ModuleTabPage', function ModuleTabPage({
  moduleId,
  entry,
  label,
  subtitle,
  layout = 'default',
  theme,
  user,
  onToast,
  onRefresh,
}: {
  moduleId: string
  entry: string
  label: string
  subtitle?: string
  layout?: 'default' | 'full'
  theme: 'light' | 'dark'
  user: string
  onToast: (text: string, error?: boolean) => void
  onRefresh: () => Promise<void>
}) {
  const { ready, frame } = useModuleTabFrame({ moduleId, entry, theme, user, onToast, onRefresh })

  if (layout === 'full') {
    return (
      <div className="module-tab-full">
        <iframe
          ref={frame.ref}
          className={`module-tab-frame is-full ${ready ? 'is-ready' : ''}`.trim()}
          src={frame.src}
          title={label}
          onLoad={frame.onLoad}
        />
      </div>
    )
  }

  return (
    <div>
      <ModuleTabHeader label={label} subtitle={subtitle} />
      <iframe
        ref={frame.ref}
        className={`module-tab-frame ${ready ? 'is-ready' : ''}`.trim()}
        src={frame.src}
        title={label}
        onLoad={frame.onLoad}
      />
    </div>
  )
})
