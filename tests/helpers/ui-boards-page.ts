/** The boards page and the frame of the page on a test boardd, for the override tests of both. */
import { FakeElement, fakeDocument, findAll, h, render, stubFetch, textOf, type FakeNode, type FetchCall } from './ui-dom.ts'
import type { Board, ModuleInfo, ModuleRequest, Slot, State } from '../../src/shared/types.ts'
import { BoardsPage } from '../../src/ui/frontend/sdk.ts'
import { chip, moduleInfo, testBoard, YOU } from './ui-boards.ts'
import { inShell, testState } from './ui-shell.ts'

export const slot = (n: number): Slot => ({ slot: n, module: 'power', label: null, config: {}, device: null, confirmedAt: null, canReset: true, canFastboot: true })
export const at = (board: Board, n: number): Board => ({ ...board, slot: n })

/** A free board, yours with alice waiting, alice's with you waiting, one with its port offline, a remote one, an empty slot. */
export const BOARDS: Board[] = [
  at(testBoard({ name: 'a' }), 1),
  at(testBoard({ name: 'b', holder: YOU, waiters: ['user:alice'] }), 2),
  at(testBoard({ name: 'c', holder: 'user:alice', waiters: [YOU] }), 3),
  at(testBoard({ name: 'd', chips: [chip('die0', false)] }), 4),
  testBoard({ name: 'r1', remote: { peerLabel: 'lab', remoteSlot: 1 } }),
]
export const SLOTS = [1, 2, 3, 4, 5].map(slot)

export function state(overrides: Partial<State> = {}): State {
  return testState({ boards: BOARDS, slots: SLOTS, ...overrides })
}

export interface Sent { method: string, path: string, body: unknown }

/** A boardd that answers the log of every board and records every write. */
export function boardd(log: string[] = ['boot ok', 'login:']) {
  const sent: Sent[] = []
  const server: { sent: Sent[], failLog: boolean, calls: FetchCall[] } = { sent, failLog: false, calls: stubFetch((url, init) => {
    const path = new URL(url, 'http://boardd.test').pathname
    if (init.method && init.method !== 'GET') sent.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : null })
    if (path === '/api/log') return server.failLog ? new Response(JSON.stringify({ error: '串口忙' }), { status: 500 }) : { lines: log }
    if (path === '/api/modules/requests') return { requests: [] }
    return {}
  }) }
  return server
}

export const byClass = (name: string, root: FakeNode = fakeDocument.body) =>
  findAll(root, element => (element.getAttribute('class') ?? '').split(' ').includes(name))
export const card = (name: string) => findAll(fakeDocument.body, element => element.getAttribute('data-board') === name)[0]!
export const tab = (label: string) => findAll(fakeDocument.body, element => element.getAttribute('role') === 'tab' && textOf(element).startsWith(label))[0]!
export const sheetTitle = () => byClass('sheet-title').map(textOf)
export const activeTab = () => findAll(byClass('sheet')[0] ?? fakeDocument.body, element => element.getAttribute('role') === 'tab' && element.getAttribute('aria-selected') === 'true').map(textOf)

export const page = (overrides: Partial<Parameters<typeof inShell>[1]> = {}) => render(inShell(h(BoardsPage), { state: state(), ...overrides }))

/** The page as markup, attributes in the order they were set, with React's generated ids made equal. */
export function markup(node: FakeNode): string {
  if (!(node instanceof FakeElement)) return node.textContent
  const attributes = [...node.attributes].map(([name, value]) => ` ${name}="${value}"`).join('')
  return `<${node.nodeName}${attributes}>${node.childNodes.map(markup).join('')}</${node.nodeName}>`.replace(/:r[0-9a-z]+:/g, ':id:')
}

export const NAV_MODULE: ModuleInfo = {
  ...moduleInfo('lab-tools'),
  manifest: { ...moduleInfo('lab-tools').manifest, name: '实验室工具', ui: { title: '实验室工具', navTabs: [{ key: 'tools', label: '工具', entry: 'index.html', subtitle: '常用脚本' }] } },
}

export const REQUEST: ModuleRequest = {
  id: 'q1', moduleId: 'lab-tools', prompt: '请按一下复位键', choices: ['好了', '做不到'], status: 'pending', answer: null,
  createdAt: '2026-12-30T00:00:00.000Z', expiresAt: '2026-12-30T00:05:00.000Z', answeredBy: null, cancelledBy: null,
  updatedAt: '2026-12-30T00:00:00.000Z', requester: 'user:alice',
}

/** A boardd for the whole page: two boards, a module with a sidebar tab, one pending request. */
export function fullBoardd() {
  const sent: Sent[] = []
  stubFetch((url, init) => {
    const path = new URL(url, 'http://boardd.test').pathname
    if (init.method && init.method !== 'GET') sent.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : null })
    if (path === '/api/modules') return { modules: [NAV_MODULE] }
    if (path === '/api/modules/requests') return { requests: [REQUEST] }
    return state()
  })
  return sent
}
