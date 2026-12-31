/** The workbench frontends boardd offers: the pages it bundles and the frontends of enabled modules (docs/frontend.md). */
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

/** The page bundled next to `uiDir`, as its manifest describes it; without one, the fallback name for older builds. */
function bundledFrontend(uiDir: string, fallback?: { id?: string; name?: string }): FrontendListing | null {
  if (!uiDir) return null
  try {
    const descriptor = JSON.parse(readFileSync(join(uiDir, '..', 'manifest.json'), 'utf8'))
    const entry = descriptor.ui?.frontend
    if (typeof descriptor.id === 'string' && descriptor.id && typeof descriptor.name === 'string'
      && entry?.version === 1 && entry.entry === 'index.html') return { id: descriptor.id, name: descriptor.name, builtin: true, version: 1 }
  } catch {}
  if (!fallback) return null
  return { id: fallback.id ?? '', name: fallback.name ?? 'SimpleUI', builtin: true, version: 1 }
}

/** A page bundled into boardd: `uiDir` holds its `index.html`. */
export interface BuiltinPageInput {
  id?: string
  name?: string
  uiDir: string
}

export interface FrontendsOptions {
  /** Bundled pages boardd can serve. Without it, `uiDir` is the single bundled page. */
  builtins?: BuiltinPageInput[]
}

export interface ResolvedFrontend {
  kind: 'builtin' | 'redirect' | 'page'
  id: string
  /** The bundled page to serve (`builtin`, or `page` for a version 2 override). */
  uiDir?: string
  /** Where the root redirects for a version 1 module page. */
  location?: string
}

export interface Frontends {
  /** `GET /api/frontends`: what can be opened, and the default. */
  list(): FrontendsResponse
  /** The frontend in use: the saved choice while it is offered, else the configured default, else the bundled page. */
  current(): string | null
  /** The bundled page `current()` serves; null for a version 1 module page that redirects instead. */
  currentPage(): { id: string; uiDir: string } | null
  /** How the root opens `id`: a bundled page, a version 1 module redirect, a version 2 page, or null when unknown. */
  resolve(id: string): ResolvedFrontend | null
  /** The bundled page to serve for `id`, falling back to SimpleUI. */
  builtinPage(id?: string): { id: string; uiDir: string } | null
  /** Every bundled page directory, in listing order. */
  builtinDirs(): string[]
  /** Save `id` as the choice for later visits and restarts; false when it is not offered. */
  choose(id: string, actor?: string): boolean
  /** Where the root sends a visit selecting `id`: a version 1 module's own page, or null for the bundled page. */
  redirect(id: string): string | null
}

/**
 * `uiDir` is the legacy single bundled page, `defaultId` the frontend `boards serve --frontend` selects. A module's
 * frontend is offered while the module is enabled and every file it names is inside its `ui/` directory; it can never
 * take a bundled id, and a second entry with the same title (such as an old copy of a bundled frontend) is left out.
 */
export function createFrontends(service: BoardService, uiDir: string | null, defaultId?: string, options: FrontendsOptions = {}): Frontends {
  const configured = defaultId || null
  const inputs: BuiltinPageInput[] = options.builtins?.length ? options.builtins : uiDir ? [{ uiDir }] : []
  const builtins = inputs.flatMap(input => {
    if (!existsSync(join(input.uiDir, 'index.html'))) return []
    const meta = bundledFrontend(input.uiDir, { id: input.id, name: input.name })
    if (!meta) return []
    return [{ id: input.id || meta.id, name: input.name || meta.name, uiDir: input.uiDir }]
  })
  const bundledIds = new Set(builtins.map(item => item.id).filter(Boolean))

  const listing = (id: string): FrontendListing | null => {
    if (bundledIds.has(id)) return null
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

  const offered = (): FrontendListing[] => {
    const items: FrontendListing[] = []
    const seenIds = new Set<string>()
    const seenTitles = new Set<string>()
    const add = (item: FrontendListing | null) => {
      if (!item) return
      if (item.id && seenIds.has(item.id)) return
      const title = item.name.trim().toLowerCase() || item.id.toLowerCase()
      if (seenTitles.has(title)) return
      if (item.id) seenIds.add(item.id)
      seenTitles.add(title)
      items.push(item)
    }
    for (const page of builtins) add({ id: page.id, name: page.name, builtin: true, version: 1 })
    for (const mod of service.modulesManager.list()) add(listing(mod.manifest.id))
    return items
  }

  const page = (id?: string): { id: string; uiDir: string } | null => {
    const found = id !== undefined ? builtins.find(item => item.id === id) : null
    const chosen = found ?? builtins.find(item => item.id === 'simple-ui') ?? builtins[0]
    return chosen ? { id: chosen.id, uiDir: chosen.uiDir } : null
  }

  const current = (): string | null => {
    const items = offered()
    const saved = service.frontendSelection()
    if (saved && items.some(item => item.id === saved)) return saved
    if (configured && items.some(item => item.id === configured)) return configured
    const bundled = items.find(item => item.builtin && item.id === 'simple-ui') ?? items.find(item => item.builtin)
    return bundled?.id ?? items[0]?.id ?? null
  }

  return {
    list: () => {
      const items = offered()
      const saved = service.frontendSelection()
      const stored = saved && items.some(item => item.id === saved) ? saved : null
      return { frontends: items, default: stored ?? configured }
    },
    current,
    currentPage: () => {
      const id = current()
      if (!id) return page()
      if (builtins.some(item => item.id === id)) return page(id)
      const found = listing(id)
      if (!found) return page()
      // A version 1 module page redirects; a version 2 module overrides the bundled SimpleUI page.
      return found.version === 2 ? page() : null
    },
    resolve: id => {
      const bundledPage = builtins.find(item => item.id === id)
      if (bundledPage) return { kind: 'builtin', id, uiDir: bundledPage.uiDir }
      const found = listing(id)
      if (!found) return null
      if (found.version === 1) {
        const frontend = service.modulesManager.get(id)?.manifest.ui?.frontend
        return frontend ? { kind: 'redirect', id, location: `./api/modules/${encodeURIComponent(id)}/ui/${frontend.entry}` } : null
      }
      const bundledPageFallback = page()
      return bundledPageFallback ? { kind: 'page', id, uiDir: bundledPageFallback.uiDir } : null
    },
    builtinPage: id => page(id),
    builtinDirs: () => builtins.map(item => item.uiDir),
    choose: (id, actor = 'user:boardd') => {
      const target = id === '' ? 'simple-ui' : id
      if (!offered().some(item => item.id === target)) return false
      service.setFrontendSelection(actor, target)
      return true
    },
    redirect: id => {
      const resolved = builtins.some(item => item.id === id) ? null : listing(id)
      const frontend = resolved?.version === 1 ? service.modulesManager.get(id)?.manifest.ui?.frontend : null
      return frontend ? `./api/modules/${encodeURIComponent(id)}/ui/${frontend.entry}` : null
    },
  }
}
