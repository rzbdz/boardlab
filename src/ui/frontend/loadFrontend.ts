/**
 * Picks the frontend for this visit and loads a version 2 one before the first render: its style sheets, then its
 * entry, whose overrides it sets. Whatever fails, the page comes up as BoardLab's own, with a notice saying why.
 */
import type { FrontendListing, FrontendsResponse } from '../../shared/types.ts'
import { api, workbenchRoot } from '../api.ts'
import { takeNotice, type ActiveFrontend } from './active.ts'
import { isFrontendDefinition } from './define.ts'
import { setOverrides } from './overridable.tsx'

export interface LoadedFrontend {
  /** The version 2 frontend in use, null for BoardLab's own page. */
  active: ActiveFrontend | null
  /** Why the page is not the frontend it was asked for, to show once. */
  notice: string | null
}

export interface StyleSheet {
  /** Settles when the sheet has loaded or failed to. */
  loaded: Promise<void>
  remove: () => void
}

export interface LoaderOptions {
  /** How long the list, the style sheets and the entry may take together. */
  timeoutMs?: number
  list?: () => Promise<FrontendsResponse>
  importEntry?: (url: string) => Promise<unknown>
  addStyle?: (url: string) => StyleSheet
}

const TIMEOUT_MS = 5000
const OWN_PAGE = '已打开 BoardLab 自带的页面'

function addStyleSheet(url: string): StyleSheet {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = url
  const loaded = new Promise<void>((resolve, reject) => {
    link.addEventListener('load', () => resolve())
    link.addEventListener('error', () => reject(new Error(`样式表 ${url} 无法加载`)))
  })
  document.head.appendChild(link)
  return { loaded, remove: () => link.remove() }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${Math.round(ms / 1000)} 秒内没有加载完`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)) || '原因不明'

/** The frontend asked for in the address: null without `?frontend`, '' for BoardLab's own page. */
function asked(): string | null {
  return new URLSearchParams(location.search).get('frontend')
}

async function load(listing: FrontendListing, root: URL, options: LoaderOptions, deadline: number): Promise<Record<string, unknown>> {
  const addStyle = options.addStyle ?? addStyleSheet
  const importEntry = options.importEntry ?? (url => import(url))
  const sheets: StyleSheet[] = []
  try {
    for (const style of listing.styles ?? []) sheets.push(addStyle(new URL(style, root).href))
    const [loaded] = await withTimeout(Promise.all([
      importEntry(new URL(listing.entry!, root).href),
      ...sheets.map(sheet => sheet.loaded),
    ]), Math.max(0, deadline - Date.now()))
    const definition = (loaded as { default?: unknown } | null)?.default
    if (!isFrontendDefinition(definition)) throw new Error('入口没有导出外观：需要 export default defineFrontend({ components })')
    return definition.components as Record<string, unknown>
  } catch (error) {
    for (const sheet of sheets) sheet.remove()
    throw error
  }
}

export async function loadFrontend(options: LoaderOptions = {}): Promise<LoadedFrontend> {
  const kept = takeNotice()
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const fallback = (notice: string | null): LoadedFrontend => ({ active: null, notice: kept ?? notice })
  const wanted = asked()
  if (wanted === '') return fallback(null)

  let catalog: FrontendsResponse
  try {
    catalog = await withTimeout((options.list ?? api.frontends)(), timeoutMs)
  } catch (error) {
    return fallback(wanted ? `无法读取外观列表，${OWN_PAGE}：${reasonOf(error)}` : null)
  }
  const id = wanted ?? catalog.default
  if (!id) return fallback(null)
  const listing = catalog.frontends.find(frontend => frontend.id === id)
  if (!listing) return fallback(`外观「${id}」没有安装、没有启用或缺少文件，${OWN_PAGE}。`)
  // Version 1 pages open through boardd's redirect at the root; reaching this page instead is no failure.
  if (listing.builtin || listing.version !== 2 || !listing.entry) return fallback(null)

  const root = new URL(workbenchRoot(), document.baseURI)
  let components: Record<string, unknown>
  try {
    components = await load(listing, root, options, deadline)
  } catch (error) {
    return fallback(`外观「${listing.name}」加载失败，${OWN_PAGE}：${reasonOf(error)}`)
  }
  const { unknown, invalid } = setOverrides(components)
  if (unknown.length) console.warn(`BoardLab: frontend ${id} overrides components the page does not have, ignored: ${unknown.join(', ')}`)
  if (invalid.length) console.warn(`BoardLab: frontend ${id} gives something other than a component for: ${invalid.join(', ')}`)
  // Leaving goes to the root unless the root would select another frontend.
  const leaveTo = !catalog.default || catalog.default === id ? root.pathname : `${root.pathname}?frontend=`
  return { active: { id, name: listing.name, leaveTo }, notice: kept }
}
