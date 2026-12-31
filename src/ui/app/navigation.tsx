/** The sections the shell offers: features, the tabs modules contribute, their icons and the route in the hash. */
import type { ComponentType, ReactNode } from 'react'
import type { ModuleInfo, State } from '../../shared/types.ts'
import { IconCpu, IconGlobe, IconHistory, IconModules, IconRadar, IconSettings, IconTerminal } from '../components/index.ts'
import { BoardsPage, boardsFeature } from '../features/boards/index.ts'
import { DebugPage, debugFeature } from '../features/debug/index.ts'
import { HistoryPage, historyFeature } from '../features/history/index.ts'
import { ModulesPage, modulesFeature } from '../features/modules/index.ts'
import { ScanPage, scanFeature } from '../features/scan/index.ts'
import { SettingsPage, settingsFeature } from '../features/settings/index.ts'
import type { FeatureDescriptor, SectionId } from './context.ts'
import type { SidebarItem } from './Sidebar.tsx'

const FEATURES: FeatureDescriptor[] = [boardsFeature, scanFeature, modulesFeature, historyFeature, settingsFeature, debugFeature]

/** The page of each section. Each is overridable, so a frontend's page is the one rendered here. */
export const PAGES: Record<SectionId, ComponentType> = {
  boards: BoardsPage,
  history: HistoryPage,
  scan: ScanPage,
  modules: ModulesPage,
  settings: SettingsPage,
  debug: DebugPage,
}

export interface ModuleTab {
  moduleId: string
  entry: string
  label: string
  subtitle?: string
  layout?: 'default' | 'full'
}

function navIcon(name?: string, fallback?: ComponentType<{ size?: number }>): ReactNode {
  switch (name) {
    case 'radar': return <IconRadar size={17} />
    case 'globe': return <IconGlobe size={17} />
    case 'cpu': return <IconCpu size={17} />
    case 'history': return <IconHistory size={17} />
    case 'modules': return <IconModules size={17} />
    case 'settings': return <IconSettings size={17} />
    case 'terminal': return <IconTerminal size={17} />
    default: {
      const Icon = fallback ?? IconModules
      return <Icon size={17} />
    }
  }
}

export function parseHash(): { section: SectionId, subRoute: string } {
  const raw = location.hash.replace(/^#/, '')
  const slash = raw.indexOf('/')
  const head = slash >= 0 ? raw.slice(0, slash) : raw
  const subRoute = slash >= 0 ? raw.slice(slash + 1) : ''
  if (head) return { section: head, subRoute }
  return { section: 'boards', subRoute: '' }
}

/** The sections in navigation order, and the module tabs among them by section id. */
export function buildNavigation(state: State | null, modules: ModuleInfo[]): { items: SidebarItem[], moduleTabs: Map<string, ModuleTab> } {
  const hasSlots = (state?.slots.length ?? 0) > 0
  const entries: Array<SidebarItem & { order: number }> = []
  const moduleTabs = new Map<string, ModuleTab>()

  for (const feature of FEATURES) {
    if (feature.moduleContributed) continue
    if (feature.previewOnly && !state?.previewDebug) continue
    const Icon = feature.icon
    entries.push({
      id: feature.id,
      label: feature.label,
      icon: <Icon size={17} />,
      badge: state && feature.badge ? feature.badge(state) : null,
      order: feature.order,
    })
  }

  for (const mod of modules) {
    if (!mod.enabled) continue
    for (const nt of mod.manifest.ui?.navTabs ?? []) {
      if (nt.when === 'hasSlots' && !hasSlots) continue
      const feature = FEATURES.find(f => f.id === nt.key)
      if (feature) {
        if (entries.some(e => e.id === feature.id)) continue
        entries.push({
          id: feature.id,
          label: nt.label || feature.label,
          icon: navIcon(nt.icon, feature.icon),
          badge: state && feature.badge ? feature.badge(state) : null,
          order: nt.order ?? feature.order,
        })
      } else if (nt.entry && !entries.some(e => e.id === nt.key)) {
        entries.push({
          id: nt.key,
          label: nt.label || mod.manifest.name,
          icon: navIcon(nt.icon),
          badge: null,
          order: nt.order ?? 25,
        })
        moduleTabs.set(nt.key, {
          moduleId: mod.manifest.id,
          entry: nt.entry,
          label: nt.label || mod.manifest.name,
          subtitle: nt.subtitle,
          layout: nt.layout,
        })
      }
    }
  }

  return { items: entries.sort((a, b) => a.order - b.order), moduleTabs }
}
