/** Which workbench frontends the settings page offers, and which of them is the one showing this page. */
import type { ModuleInfo } from '../../../shared/types.ts'

export interface Frontend {
  id: string
  name: string
  builtin: boolean
}

export interface FrontendChoice extends Frontend {
  current: boolean
}

/**
 * This page is SimpleUI, the frontend boardd bundles, and `GET /api/frontends` lists it as the only builtin entry.
 * Returns the rows to offer, or null when there is nothing to choose: the list has not loaded, could not be read,
 * or holds no frontend besides this one.
 */
export function frontendChoices(list: Frontend[] | null): FrontendChoice[] | null {
  if (!list || !list.some(frontend => !frontend.builtin)) return null
  return list.map(frontend => ({ ...frontend, current: frontend.builtin }))
}

/** Changes whenever an installed module could add or remove a frontend, so the list is read again only then. */
export function frontendsKey(modules: ModuleInfo[]): string {
  return modules
    .filter(mod => mod.manifest.ui?.frontend)
    .map(mod => `${mod.manifest.id}:${mod.enabled ? 1 : 0}:${mod.manifest.version}`)
    .join(',')
}
