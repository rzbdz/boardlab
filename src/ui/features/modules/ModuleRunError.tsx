import { overridable } from '../../frontend/overridable.tsx'
/** Why an enabled module is not running, and what brings it back. */
export const ModuleRunError = overridable('ModuleRunError', function ModuleRunError({ error }: { error: string }) {
  return (
    <div className="mod-run-error" role="alert">
      <p className="mod-inline-error">{error}</p>
      <p className="field-hint">下次调用这个模块时，boardd 会再次启动它；订阅了事件的模块由 boardd 自动重启。</p>
    </div>
  )
})
