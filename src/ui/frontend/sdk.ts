/**
 * `boardlab/ui`: what a version 2 frontend builds on (docs/frontend.md). The components are the ones in use, overrides
 * included; `builtin` gives BoardLab's own. Within version 2 exports are only added. Nothing in the page imports this.
 */
export * from './components.ts'
export type * from './props.ts'
export { builtin } from './overridable.tsx'
export { defineFrontend, type ComponentOverrides, type FrontendDefinition, type OverridableName, type PropsOf } from './define.ts'

export { useShell, type ConfirmOptions, type FeatureDescriptor, type SectionId, type ShellContextValue } from '../app/context.ts'
export type { NavItem, ShellProps } from '../app/Shell.tsx'
export type { SidebarItem } from '../app/Sidebar.tsx'
export type { ResolvedTheme, ThemePref } from '../app/theme.ts'
export { ApiError, api, appPath, workbenchRoot } from '../api.ts'

export type { ButtonProps, ButtonVariant, IconButtonProps } from '../components/Button.tsx'
export type { ConsoleDie } from '../components/Console.tsx'
export type { MenuItem } from '../components/Menu.tsx'
export type { PanelProps, RowProps } from '../components/Panel.tsx'
export type { DotTone, KvItem, SlotTone } from '../components/Primitives.tsx'
export type { SegmentedOption } from '../components/Segmented.tsx'
export type { ToastItem } from '../components/Toasts.tsx'
export * from '../components/format.ts'
export * from '../components/keys.ts'
export { useEscape } from '../components/useEscape.ts'
export { useReturnFocus } from '../components/useReturnFocus.ts'

export * from '../features/boards/boardConsole.ts'
export * from '../features/boards/boardLog.ts'
export * from '../features/boards/boardMenu.ts'
export * from '../features/boards/boardState.ts'
export * from '../features/boards/logLines.ts'
export * from '../features/history/historyFilters.ts'
export * from '../features/history/historyFormat.ts'
export * from '../features/history/historyModel.ts'
export * from '../features/history/historyRecovery.ts'
export * from '../features/modules/moduleDiscovery.ts'
export * from '../features/modules/moduleHelpers.tsx'
export { useModuleFilter, type ModuleFilter } from '../features/modules/ModuleFilter.tsx'
export * from '../features/settings/frontends.ts'
export * from '../features/settings/settingsState.ts'

export type * from '../../shared/types.ts'
