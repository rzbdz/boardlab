/** The typed shape of a version 2 frontend's default export (docs/frontend.md). */
import type { ComponentProps, ComponentType } from 'react'
import type * as components from './components.ts'

type Components = typeof components

/** The name of every component a frontend can override. */
export type OverridableName = keyof Components

/** The props BoardLab passes to the component `N`, and so to its override. */
export type PropsOf<N extends OverridableName> = ComponentProps<Components[N]>

/** Overrides by component name; each must accept the props of the component it replaces. */
export type ComponentOverrides = { [N in OverridableName]?: ComponentType<PropsOf<N>> }

export interface FrontendDefinition {
  components: ComponentOverrides
}

/** Checks a frontend against the page's components and returns it unchanged, for `export default`. */
export function defineFrontend(frontend: FrontendDefinition): FrontendDefinition {
  return frontend
}

/** Whether `value` is shaped like what `defineFrontend` returns; the names and components are checked when they are set. */
export function isFrontendDefinition(value: unknown): value is FrontendDefinition {
  if (!value || typeof value !== 'object') return false
  const map = (value as { components?: unknown }).components
  return Boolean(map) && typeof map === 'object' && !Array.isArray(map)
}
