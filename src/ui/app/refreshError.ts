/**
 * Decides how the shell reports a failed refresh, of the whole state or of the module list alone: the panel for data
 * that never loaded, one toast for loaded data that has gone stale.
 */

/** What the shell knows about earlier refreshes when the next one fails. */
export interface RefreshHealth {
  /** A refresh has succeeded at least once, so the page shows data. */
  loaded: boolean
  /** The latest refresh failed and none has succeeded since. */
  failing: boolean
}

export interface RefreshFailureNotice {
  /** Text for the panel that stands in for the page; null when the page shows data. */
  panel: string | null
  /** Text for an error toast; null when nothing new is to be said. */
  toast: string | null
}

/** Why the refresh failed, in words a person can act on. fetch rejects with a TypeError when boardd cannot be reached. */
export function refreshErrorReason(error: unknown): string {
  if (error instanceof TypeError) return '连不上 boardd。请确认 boardd 正在运行，并检查网络和网页地址。'
  const message = error instanceof Error ? error.message.trim() : String(error ?? '').trim()
  return message || '原因不明，请确认 boardd 正在运行。'
}

function failureNotice(error: unknown, health: RefreshHealth, stale: string): RefreshFailureNotice {
  const reason = refreshErrorReason(error)
  if (!health.loaded) return { panel: reason, toast: null }
  // The toast only marks the change from working to failing, not every refresh that keeps failing.
  if (health.failing) return { panel: null, toast: null }
  return { panel: null, toast: `${stale}${reason}` }
}

/** A failed read of the state: the connection banner stays while it keeps failing. */
export function refreshFailureNotice(error: unknown, health: RefreshHealth): RefreshFailureNotice {
  return failureNotice(error, health, '刷新失败，页面上的数据可能已过时：')
}

/** A failed read of the module list alone: the page keeps the last list it read, without a banner. */
export function modulesFailureNotice(error: unknown, health: RefreshHealth): RefreshFailureNotice {
  return failureNotice(error, health, '读取模块列表失败，显示的模块可能已过时：')
}
