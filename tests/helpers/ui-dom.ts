/**
 * Just enough of a browser for react-dom to mount the web page's components in Node: elements, text, events with
 * capture and bubbling, focus, location, history, storage, EventSource and fetch stubs. It lets a test render a real
 * component, run its effects and click it, without a browser or a DOM library.
 *
 * react-dom decides when it loads whether a DOM exists, so a test file imports this module before any module that
 * loads react-dom (every component does, through Sheet, Menu or Dialog). Vitest runs each test file in its own
 * environment, so the globals stay with the file that installed them.
 */
import { act, createElement, type ReactElement } from 'react'

type Handler = (event: FakeEvent) => void
interface Listener { fn: Handler, capture: boolean }

class FakeEventTarget {
  private readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, fn: Handler | null, options?: boolean | { capture?: boolean }): void {
    if (!fn) return
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) ?? []
    if (!list.some(item => item.fn === fn && item.capture === capture)) list.push({ fn, capture })
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, fn: Handler | null, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item.fn !== fn || item.capture !== capture))
  }

  fire(event: FakeEvent, capture: boolean): void {
    for (const item of [...this.listeners.get(event.type) ?? []]) {
      if (item.capture !== capture) continue
      event.currentTarget = this
      item.fn.call(this, event)
    }
  }
}

export class FakeEvent {
  target: FakeEventTarget | null = null
  currentTarget: FakeEventTarget | null = null
  defaultPrevented = false
  propagationStopped = false
  readonly timeStamp = Date.now()
  readonly isTrusted = true
  constructor(readonly type: string, readonly bubbles = true, extra: Record<string, unknown> = {}) {
    Object.assign(this, extra)
  }
  preventDefault(): void { this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
  stopImmediatePropagation(): void { this.propagationStopped = true }
}

class FakeKeyboardEvent extends FakeEvent {
  constructor(type: string, init: { bubbles?: boolean } & Record<string, unknown> = {}) {
    super(type, Boolean(init.bubbles), init)
  }
}

/** The window of an iframe: an event target that records what the host posts to it. */
export class FakeFrameWindow extends FakeEventTarget {
  readonly posted: unknown[] = []
  postMessage(message: unknown): void { this.posted.push(message) }
}

const HTML_NS = 'http://www.w3.org/1999/xhtml'

export class FakeNode extends FakeEventTarget {
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  constructor(readonly nodeType: number, readonly nodeName: string, readonly ownerDocument: FakeDocument | null) {
    super()
  }
  get children(): FakeElement[] { return this.childNodes.filter((child): child is FakeElement => child instanceof FakeElement) }
  dispatchEvent(event: FakeEvent): boolean {
    dispatch(this, event)
    return !event.defaultPrevented
  }

  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? []
    return siblings[siblings.indexOf(this) + 1] ?? null
  }
  get parentElement(): FakeElement | null { return this.parentNode instanceof FakeElement ? this.parentNode : null }
  appendChild<T extends FakeNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    child.parentNode?.removeChild(child)
    const index = ref ? this.childNodes.indexOf(ref) : -1
    if (index < 0) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    child.parentNode = this
    return child
  }
  removeChild<T extends FakeNode>(child: T): T {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }
  remove(): void { this.parentNode?.removeChild(this) }
  contains(node: FakeNode | null): boolean {
    for (let current = node; current; current = current.parentNode) if (current === this) return true
    return false
  }
  get textContent(): string { return this.childNodes.map(child => child.textContent).join('') }
  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    if (value) this.appendChild(new FakeText(String(value), this.ownerDocument))
  }
}

class FakeText extends FakeNode {
  constructor(public data: string, doc: FakeDocument | null) { super(3, '#text', doc) }
  get nodeValue(): string { return this.data }
  set nodeValue(value: string) { this.data = value }
  override get textContent(): string { return this.data }
  override set textContent(value: string) { this.data = value }
}

export class FakeElement extends FakeNode {
  readonly attributes = new Map<string, string>()
  readonly style: Record<string, unknown> = {
    setProperty(name: string, value: string) { (this as Record<string, unknown>)[name] = value },
    removeProperty(name: string) { delete (this as Record<string, unknown>)[name] },
  }
  readonly dataset: Record<string, string> = {}
  readonly offsetWidth = 0
  readonly offsetHeight = 0
  constructor(tag: string, readonly namespaceURI: string, doc: FakeDocument | null) {
    super(1, namespaceURI === HTML_NS ? tag.toUpperCase() : tag, doc)
  }
  get tagName(): string { return this.nodeName }
  get type(): string { return this.getAttribute('type') ?? (this.nodeName === 'INPUT' ? 'text' : '') }
  setAttribute(name: string, value: string): void { this.attributes.set(name, String(value)) }
  setAttributeNS(_ns: string | null, name: string, value: string): void { this.setAttribute(name, value) }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null }
  hasAttribute(name: string): boolean { return this.attributes.has(name) }
  removeAttribute(name: string): void { this.attributes.delete(name) }
  removeAttributeNS(_ns: string | null, name: string): void { this.removeAttribute(name) }
  private frameWindow: FakeFrameWindow | null = null
  /** An iframe's window, the same one for every load, as a browser's WindowProxy is. */
  get contentWindow(): FakeFrameWindow | null {
    if (this.nodeName !== 'IFRAME') return null
    return this.frameWindow ??= new FakeFrameWindow()
  }
  /** Takes the focus, unless disabled, as a browser does; there are no focus events. */
  focus(_options?: { preventScroll?: boolean }): void {
    if (this.ownerDocument && !this.hasAttribute('disabled')) this.ownerDocument.focused = this
  }
  blur(): void {
    if (this.ownerDocument?.focused === this) this.ownerDocument.focused = null
  }
  scrollIntoView(): void {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 } }
}

class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement
  readonly body: FakeElement
  oninput = null
  defaultView: unknown = null
  constructor(public baseURI: string) {
    super(9, '#document', null)
    this.documentElement = this.createElement('html')
    this.body = this.createElement('body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }
  focused: FakeElement | null = null
  /** The focused element while it is in the page, the body otherwise. */
  get activeElement(): FakeElement { return this.focused && this.contains(this.focused) ? this.focused : this.body }
  createElement(tag: string): FakeElement { return new FakeElement(tag, HTML_NS, this) }
  createElementNS(ns: string, tag: string): FakeElement { return new FakeElement(tag, ns, this) }
  createTextNode(text: string): FakeText { return new FakeText(text, this) }
}

/** An EventSource that records its address and lets a test push named events into it. */
export class FakeEventSource extends FakeEventTarget {
  static readonly opened: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {
    super()
    FakeEventSource.opened.push(this)
  }
  close(): void { this.closed = true }
  emit(type: string, data: unknown = {}): void {
    this.fire(new FakeEvent(type, false, { data: JSON.stringify(data) }), false)
  }
}

class MemoryStorage {
  private readonly data = new Map<string, string>()
  getItem(key: string): string | null { return this.data.get(key) ?? null }
  setItem(key: string, value: string): void { this.data.set(key, String(value)) }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

const ORIGIN = 'http://boardd.test'
export const fakeDocument = new FakeDocument(`${ORIGIN}/`)
/** `replaced` records the addresses `location.replace` was asked to open; the page stays where it is. */
export const fakeLocation = {
  origin: ORIGIN, hash: '', pathname: '/', search: '', replaced: [] as string[],
  get href() { return `${ORIGIN}${this.pathname}${this.search}${this.hash}` },
  replace(url: string) { this.replaced.push(url) },
}
const fakeWindow = Object.assign(new FakeEventTarget(), {
  document: fakeDocument,
  location: fakeLocation,
  history: {
    pushState: (_state: unknown, _title: string, url: string) => { fakeLocation.hash = url.startsWith('#') ? url : '' },
    replaceState: (_state: unknown, _title: string, url: string) => { fakeLocation.hash = url.startsWith('#') ? url : '' },
  },
  localStorage: new MemoryStorage(),
  sessionStorage: new MemoryStorage(),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({ columnGap: '4px' }),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  HTMLIFrameElement: class {},
  innerWidth: 1280,
  innerHeight: 800,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
})
fakeDocument.defaultView = fakeWindow

for (const [name, value] of Object.entries({
  window: fakeWindow,
  document: fakeDocument,
  location: fakeWindow.location,
  history: fakeWindow.history,
  localStorage: fakeWindow.localStorage,
  sessionStorage: fakeWindow.sessionStorage,
  EventSource: FakeEventSource,
  KeyboardEvent: FakeKeyboardEvent,
  MutationObserver: class { observe() {} disconnect() {} },
  ResizeObserver: fakeWindow.ResizeObserver,
  getComputedStyle: fakeWindow.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

/** Points the page at `path` on boardd, query included, as if it had been opened there, for appPath and workbenchRoot. */
export function openPageAt(path: string): void {
  const url = new URL(path, ORIGIN)
  fakeDocument.baseURI = url.href
  fakeLocation.search = url.search
  fakeLocation.hash = ''
  fakeLocation.replaced.length = 0
}

export interface FetchCall { url: string, method: string, headers: Record<string, string> }

/**
 * Replaces fetch with `answer`, which returns the JSON body, a whole Response, or throws as fetch does when the
 * server cannot be reached; records every call.
 */
export function stubFetch(answer: (url: string, init: RequestInit) => unknown): FetchCall[] {
  const calls: FetchCall[] = []
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, method: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string> | undefined) } })
    const body = await answer(url, init)
    if (body instanceof Response) return body
    return new Response(JSON.stringify(body ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return calls
}

const mounted = new Set<() => Promise<void>>()

export interface Rendered {
  container: FakeElement
  rerender: (element: ReactElement) => Promise<void>
}

/** Mounts `element` with react-dom and runs its effects. `cleanup()` unmounts everything rendered so far. */
export async function render(element: ReactElement): Promise<Rendered> {
  const { createRoot } = await import('react-dom/client')
  const container = fakeDocument.createElement('div')
  fakeDocument.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)
  await act(async () => root.render(element))
  mounted.add(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  return { container, rerender: next => act(async () => root.render(next)) }
}

export async function cleanup(): Promise<void> {
  for (const unmount of mounted) await unmount()
  mounted.clear()
  FakeEventSource.opened.length = 0
  fakeDocument.focused = null
  fakeWindow.localStorage.clear()
  fakeWindow.sessionStorage.clear()
  openPageAt('/')
}

/** Lets pending promises and timers that are already due settle inside act. */
export async function flush(): Promise<void> {
  await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
}

/** Polls `check` until it passes, for at most `timeoutMs`; for state that arrives through a timer or a request. */
export async function waitFor(check: () => void, timeoutMs = 2000): Promise<void> {
  const end = Date.now() + timeoutMs
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (Date.now() > end) throw error
    }
    await flush()
  }
}

export function dispatch(target: FakeNode, event: FakeEvent): void {
  const path: FakeEventTarget[] = []
  for (let node: FakeNode | null = target; node; node = node.parentNode) path.push(node)
  path.push(fakeWindow)
  event.target = target
  for (const node of [...path].reverse()) {
    if (event.propagationStopped) break
    node.fire(event, true)
  }
  for (const node of event.bubbles ? path : [target]) {
    if (event.propagationStopped) break
    node.fire(event, false)
  }
}

export async function click(target: FakeElement): Promise<void> {
  await act(async () => dispatch(target, new FakeEvent('click', true, { button: 0 })))
}

/**
 * Presses `key` (`'Enter'`, `' '`) on `target` with a keydown. The fake has no default actions, so a focused button is
 * not clicked; the returned event says whether a handler cancelled the default action the browser would take.
 */
export async function press(target: FakeElement, key: string): Promise<FakeEvent> {
  const event = new FakeEvent('keydown', true, { key })
  await act(async () => dispatch(target, event))
  return event
}

/** Presses `key` on whatever has the focus, as a person at the keyboard does. */
export async function pressFocused(key: string): Promise<FakeEvent> {
  return press(fakeDocument.activeElement, key)
}

/**
 * Presses `key` inside an iframe's page: the keydown reaches the frame's window in the bubble phase, after the
 * handlers of the page in the frame, which a test registers on the window before the frame loads.
 */
export async function pressInFrame(frame: FakeElement, key: string, extra: Record<string, unknown> = {}): Promise<FakeEvent> {
  const win = frame.contentWindow!
  const event = new FakeEvent('keydown', true, { key, ...extra })
  event.target = win
  await act(async () => win.fire(event, false))
  return event
}

/** Fires the iframe's load event, which React handles on the element itself. */
export async function loadFrame(frame: FakeElement): Promise<void> {
  await act(async () => dispatch(frame, new FakeEvent('load', false)))
}

export async function typeInto(input: FakeElement, value: string): Promise<void> {
  await act(async () => {
    (input as unknown as { value: string }).value = value
    dispatch(input, new FakeEvent('input'))
  })
}

export function findAll(root: FakeNode, match: (element: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = []
  const walk = (node: FakeNode) => {
    if (node instanceof FakeElement && match(node)) found.push(node)
    node.childNodes.forEach(walk)
  }
  walk(root)
  return found
}

export const textOf = (node: FakeNode): string => node.textContent.trim()

/** Buttons whose text or aria-label is `label`, anywhere on the page (portals render into the body). */
export function buttons(label: string, root: FakeNode = fakeDocument.body): FakeElement[] {
  return findAll(root, element => element.nodeName === 'BUTTON' && (textOf(element) === label || element.getAttribute('aria-label') === label))
}

export function button(label: string, root: FakeNode = fakeDocument.body): FakeElement {
  const [found, ...more] = buttons(label, root)
  if (!found || more.length) throw new Error(`expected one button ${label}, found ${more.length + (found ? 1 : 0)}`)
  return found
}

/** The text of the tabs of the segmented control labelled `label`. */
export function tabLabels(label: string): string[] {
  const [group] = findAll(fakeDocument.body, element => element.getAttribute('role') === 'tablist' && element.getAttribute('aria-label') === label)
  if (!group) return []
  return findAll(group, element => element.getAttribute('role') === 'tab').map(tab => textOf(tab.childNodes[0]!))
}

export { act, createElement as h }
