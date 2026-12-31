/** The workbench frontends boardd offers: the page it bundles and the frontends of enabled modules (docs/frontend.md). */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import type { FrontendListing, FrontendsResponse } from '../shared/types.ts'
import type { BoardService } from './service.ts'

/** Whether `file` is a file inside the module's `ui/` directory, which is inside the module, after every symlink. */
function moduleUiFileExists(dir: string, file: string): boolean {
  try {
    const moduleRoot = realpathSync(dir)
    const uiRoot = realpathSync(join(moduleRoot, 'ui'))
    const target = realpathSync(join(uiRoot, file))
    return uiRoot.startsWith(moduleRoot + sep) && target.startsWith(uiRoot + sep) && statSync(target).isFile()
  } catch { return false }
}

/** The page bundled next to `uiDir`, as its manifest describes it; null for older builds with only the web assets. */
function bundledFrontend(uiDir: string | null): FrontendListing | null {
  if (!uiDir) return null
  try {
    const descriptor = JSON.parse(readFileSync(join(uiDir, '..', 'manifest.json'), 'utf8'))
    const entry = descriptor.ui?.frontend
    if (typeof descriptor.id === 'string' && descriptor.id && typeof descriptor.name === 'string'
      && entry?.version === 1 && entry.entry === 'index.html') return { id: descriptor.id, name: descriptor.name, builtin: true, version: 1 }
  } catch {}
  return null
}

export interface Frontends {
  /** `GET /api/frontends`: what can be opened, and the default. */
  list(): FrontendsResponse
  /** Where the root sends a visit selecting `id`: a version 1 module's own page, or null for the bundled page. */
  redirect(id: string): string | null
}

/**
 * `uiDir` is the bundled page, `defaultId` the module `boards serve --frontend` selects. A module's frontend is offered
 * while the module is enabled and every file it names is inside its `ui/` directory; it can never take the bundled id.
 */
export function createFrontends(service: BoardService, uiDir: string | null, defaultId?: string): Frontends {
  const bundled = bundledFrontend(uiDir)
  const hasPage = () => uiDir !== null && existsSync(join(uiDir, 'index.html'))

  const listing = (id: string): FrontendListing | null => {
    if (id === bundled?.id) return null
    const mod = service.modulesManager.get(id)
    const frontend = mod?.manifest.ui?.frontend
    const root = mod?.enabled && service.modulesManager.getModuleDir(id)
    if (!mod || !frontend || !root) return null
    const base = { id, name: mod.manifest.name, builtin: false }
    if (frontend.version === 1) return moduleUiFileExists(root, frontend.entry) ? { ...base, version: 1 } : null
    if (frontend.version !== 2) return null
    const styles = frontend.styles ?? []
    if (![frontend.entry, ...styles].every(file => moduleUiFileExists(root, file))) return null
    const address = (file: string) => `api/modules/${encodeURIComponent(id)}/ui/${file}?v=${encodeURIComponent(mod.manifest.version)}`
    return { ...base, version: 2, entry: address(frontend.entry), styles: styles.map(address) }
  }

  return {
    list: () => ({
      frontends: [
        ...(hasPage() ? [bundled ?? { id: '', name: 'SimpleUI', builtin: true, version: 1 as const }] : []),
        ...service.modulesManager.list().map(mod => listing(mod.manifest.id)).filter(item => item !== null),
      ],
      default: defaultId || null,
    }),
    redirect: id => {
      const found = listing(id)
      const frontend = found?.version === 1 ? service.modulesManager.get(id)?.manifest.ui?.frontend : null
      return frontend ? `./api/modules/${encodeURIComponent(id)}/ui/${frontend.entry}` : null
    },
  }
}

