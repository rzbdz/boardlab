/** Which workbench frontends the settings page offers, and which of them is the one showing this page. */
import type { ModuleInfo } from '../../../shared/types.ts'

export interface Frontend {
  id: string
  name: string
  builtin: boolean
  /** 1: a page of its own, opened by a redirect; 2: overrides parts of this page. */
  version?: 1 | 2
  /** Version 2: the entry module and style sheets, relative to the workbench root. */
  entry?: string
  styles?: string[]
}

export interface FrontendChoice extends Frontend {
  current: boolean
}

/**
 * This page is SimpleUI, the frontend boardd bundles and `GET /api/frontends` lists as the only builtin entry, either
 * on its own or with the version 2 frontend `active` overriding parts of it. Returns the rows to offer, or null when
 * there is nothing to choose: the list has not loaded, could not be read, or holds no frontend besides this one.
 */
export function frontendChoices(list: Frontend[] | null, active: string | null = null): FrontendChoice[] | null {
  if (!list || !list.some(frontend => !frontend.builtin)) return null
  const inUse = active && list.some(frontend => frontend.id === active) ? active : null
  return list.map(frontend => ({ ...frontend, current: inUse ? frontend.id === inUse : frontend.builtin }))
}

/** Changes whenever an installed module could add or remove a frontend, so the list is read again only then. */
export function frontendsKey(modules: ModuleInfo[]): string {
  return modules
    .filter(mod => mod.manifest.ui?.frontend)
    .map(mod => `${mod.manifest.id}:${mod.enabled ? 1 : 0}:${mod.manifest.version}`)
    .join(',')
}
