/**
 * Components a frontend module can replace by name (docs/frontend.md). Every component of the page is created with
 * `overridable`, which looks the override up when it renders; without one it renders BoardLab's own component and adds
 * nothing to the DOM. This file imports React only, so every layer may use it.
 */
import { Component, createElement, forwardRef, type ComponentType, type ReactNode } from 'react'

type AnyComponent = ComponentType<any>

const defaults = new Map<string, AnyComponent>()
const builtins = new WeakMap<object, AnyComponent>()
const reported = new Set<string>()
let overrides: ReadonlyMap<string, AnyComponent> = new Map()

const FORWARD_REF = Symbol.for('react.forward_ref')

function isForwardRef(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { $$typeof?: symbol }).$$typeof === FORWARD_REF
}

/** Whether React passes a ref to this component: a function component would only warn about it. */
function takesRef(value: unknown): boolean {
  return isForwardRef(value) || (typeof value === 'function' && Boolean((value as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent))
}

/** Whether `value` is something React can render as a component. */
export function isComponent(value: unknown): value is AnyComponent {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null && typeof (value as { $$typeof?: unknown }).$$typeof === 'symbol'
}

interface BoundaryProps {
  name: string
  fallback: () => ReactNode
  children?: ReactNode
}

/** Renders BoardLab's own component in place of an override that throws, and reports each name once. */
class OverrideBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override componentDidCatch(error: unknown): void {
    if (reported.has(this.props.name)) return
    reported.add(this.props.name)
    console.error(`BoardLab: the override of ${this.props.name} failed to render; using the built-in component instead.`, error)
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback() : this.props.children
  }
}

/**
 * Registers `Default` under `name` and returns a component of the same type that renders the override registered for
 * `name`, or `Default` without one. Generic components and `forwardRef` keep their type and their ref.
 */
export function overridable<C extends AnyComponent>(name: string, Default: C): C {
  if (defaults.has(name)) throw new Error(`BoardLab: the component name ${name} is registered twice.`)
  defaults.set(name, Default)
  const render = (props: Record<string, unknown>, ref?: unknown): ReactNode => {
    const own = ref === undefined ? props : { ...props, ref }
    const Override = overrides.get(name)
    if (!Override) return createElement(Default, own)
    return createElement(
      OverrideBoundary,
      { name, fallback: () => createElement(Default, own) },
      createElement(Override, takesRef(Override) ? own : props),
    )
  }
  const Wrapped: AnyComponent = isForwardRef(Default)
    ? forwardRef((props: Record<string, unknown>, ref) => render(props, ref))
    : (props: Record<string, unknown>) => render(props)
  Wrapped.displayName = name
  builtins.set(Wrapped, Default)
  return Wrapped as C
}

/** BoardLab's own component behind an overridable one, for an override that wraps it; anything else is returned as is. */
export function builtin<C extends AnyComponent>(component: C): C {
  return (builtins.get(component) ?? component) as C
}

/** The names a frontend can override, in the order the page registered them. */
export function overridableNames(): string[] {
  return [...defaults.keys()]
}

/**
 * Sets the overrides by name, once before the first render. Names the page does not have are left out and returned,
 * as are values that are not components.
 */
export function setOverrides(map: Record<string, unknown>): { unknown: string[], invalid: string[] } {
  const next = new Map<string, AnyComponent>()
  const unknown: string[] = []
  const invalid: string[] = []
  for (const [name, value] of Object.entries(map)) {
    if (!defaults.has(name)) unknown.push(name)
    else if (!isComponent(value)) invalid.push(name)
    else next.set(name, value)
  }
  overrides = next
  reported.clear()
  return { unknown, invalid }
}
