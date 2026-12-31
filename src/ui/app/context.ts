/** Read-only shell context provided to features: live state, viewer, actions, toasts, confirm, navigation. */
import { createContext, useContext, type ComponentType } from 'react'
import type { ModuleInfo, State } from '../../shared/types.ts'

export type SectionId = 'boards' | 'history' | 'scan' | 'modules' | 'settings' | 'debug' | (string & {})

export interface FeatureDescriptor {
  id: SectionId
  label: string
  icon: ComponentType<{ size?: number }>
  order: number
  /** If true, the section is only added to the sidebar when a module's manifest.ui.navTabs contributes it. */
  moduleContributed?: boolean
  /** If true, the section is only added in the offline preview server (`state.previewDebug`). */
  previewOnly?: boolean
  badge?: (state: State) => number | null
}

export interface ConfirmOptions {
  title: string
  body: string
  action: string
  danger?: boolean
  toastLabel?: string | ((result: unknown) => string)
  run: () => Promise<unknown>
}

export interface ShellContextValue {
  state: State
  modules: ModuleInfo[]
  /** Why the module list could not be read, while it never has been; null once a list is known, even a stale one. */
  modulesError: string | null
  connected: boolean
  you: string
  busy: boolean
  refreshKey: number
  subRoute: string
  /** The id of the version 2 frontend in use; null or absent for BoardLab's own page. */
  frontend?: string | null
  run: (label: string | ((result: unknown) => string), fn: () => Promise<unknown>) => Promise<boolean>
  toast: (text: string, error?: boolean) => void
  confirm: (options: ConfirmOptions) => void
  navigate: (section: SectionId, sub?: string) => void
  refresh: () => Promise<void>
}

export const ShellContext = createContext<ShellContextValue | null>(null)

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext)
  if (!ctx) throw new Error('useShell must be used inside ShellContext.Provider')
  return ctx
}
