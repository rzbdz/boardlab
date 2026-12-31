/** The version 2 frontend this page runs with, and leaving it when its module goes away. */
import type { ModuleInfo } from '../../shared/types.ts'

export interface ActiveFrontend {
  id: string
  name: string
  /** Where BoardLab's own page opens when this frontend is gone: the workbench root, or the root with `?frontend=` when the root would select another one. */
  leaveTo: string
}

const NOTICE_KEY = 'boards.frontendNotice'

/** Keeps a notice for the next page load in this tab, for when the page reloads itself. */
export function rememberNotice(text: string): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, text)
  } catch {}
}

/** The notice kept by the page before it reloaded, once. */
export function takeNotice(): string | null {
  try {
    const text = sessionStorage.getItem(NOTICE_KEY)
    sessionStorage.removeItem(NOTICE_KEY)
    return text
  } catch {
    return null
  }
}

/** Leaves `frontend` for BoardLab's own page when its module is no longer installed and enabled. Returns whether it left. */
export function leaveIfGone(frontend: ActiveFrontend | null | undefined, modules: ModuleInfo[]): boolean {
  if (!frontend || modules.some(mod => mod.manifest.id === frontend.id && mod.enabled)) return false
  rememberNotice(`外观「${frontend.name}」已停用或卸载，已换回 BoardLab 自带的页面。`)
  location.replace(`${frontend.leaveTo}${location.hash}`)
  return true
}
