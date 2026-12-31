import { afterEach, describe, expect, it } from 'vitest'
import { button, cleanup, click, fakeDocument, findAll, h, render, stubFetch, textOf, typeInto, waitFor, type FakeElement, type FakeNode } from './helpers/ui-dom.ts'
import type { HistoryResponse, Proposal, Scan, Slot } from '../src/shared/types.ts'
import type { ConfirmOptions } from '../src/ui/app/context.ts'
import { builtin, setOverrides } from '../src/ui/frontend/overridable.tsx'
import {
  DebugPage,
  HistoryDay,
  HistoryHeader,
  HistoryLoadMore,
  HistoryPage,
  ProposalSection,
  ScanAction,
  ScanHeader,
  ScanPage,
  ScanSlotRow,
  useHistoryPage,
  useScanPage,
  type DebugSectionProps,
  type HistoryEntryRowProps,
  type HistoryToolbarProps,
  type ProposalRowProps,
  type ScanEvidenceProps,
  type ScanResultChipsProps,
  type ScanSlotRowProps,
} from '../src/ui/frontend/sdk.ts'
import * as sdk from '../src/ui/frontend/sdk.ts'
import { testBoard, YOU } from './helpers/ui-boards.ts'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(async () => {
  await cleanup()
  setOverrides({})
})

const byClass = (name: string, root: FakeNode = fakeDocument.body) =>
  findAll(root, element => (element.getAttribute('class') ?? '').split(' ').includes(name))

/** The markup under `node`: tags, attributes and text, for comparing two renderings. */
function markup(node: FakeNode): string {
  if (!('attributes' in node)) return node.textContent
  const element = node as FakeElement
  const attrs = [...element.attributes.entries()].sort().map(([key, value]) => ` ${key}="${value}"`).join('')
  return `<${element.nodeName}${attrs}>${element.childNodes.map(markup).join('')}</${element.nodeName}>`
}

/** Overrides that render BoardLab's own component, to show an override changes nothing it does not change. */
function passThrough(...components: Array<Parameters<typeof builtin>[0] & { displayName?: string }>) {
  return Object.fromEntries(components.map(component => {
    const Own = builtin(component)
    return [component.displayName!, (props: object) => h(Own, props)]
  }))
}

const at = (time: string) => `2026-01-04T${time}:00.000Z`
const history = (hasMore = false): HistoryResponse => ({
  hasMore,
  leases: [
    { id: 'mine', board: 'Alpha', holder: YOU, purpose: 'bring up', startedAt: at('10:00'), status: 'released', endedAt: at('11:00'), endReason: null },
    { id: 'other', board: 'Beta', holder: 'user:sam', purpose: '', startedAt: at('10:05'), status: 'released', endedAt: at('10:50'), endReason: null },
  ],
  actions: [{ id: 1, at: at('10:30'), actor: YOU, board: 'Alpha', kind: 'reset', detail: null, ok: false, message: 'USB timeout' }],
  scans: [],
})

function historyServer(hasMore = false) {
  const urls: string[] = []
  stubFetch(url => { urls.push(url); return history(hasMore) })
  return urls
}

describe('history parts', () => {
  it('gives an override of the entry row and of the toolbar their props, and keeps the rest of the page', async () => {
    historyServer()
    function CardRow({ entry, expanded, onToggle }: HistoryEntryRowProps) {
      return h('article', { className: 'my-entry', 'data-id': entry.id },
        h('button', { type: 'button', onClick: onToggle }, entry.title),
        expanded ? h('ol', { className: 'my-steps' }, entry.steps.map(step => h('li', { key: step.key }, step.action))) : null)
    }
    function Chips({ query, onQueryChange, filterItems, filterLabel }: HistoryToolbarProps) {
      return h('div', { className: 'my-toolbar' },
        h('input', { className: 'my-search', value: query, onChange: (event: { target: { value: string } }) => onQueryChange(event.target.value) }),
        h('span', { className: 'my-filter-label' }, filterLabel),
        filterItems.flatMap(item => (item.kind === undefined || item.kind === 'item')
          ? [h('button', { key: item.label, type: 'button', className: 'my-chip', onClick: item.onSelect }, item.label)]
          : []))
    }
    setOverrides({ HistoryEntryRow: CardRow, HistoryToolbar: Chips })
    await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(byClass('my-entry')).toHaveLength(2))

    expect(byClass('my-entry').map(row => row.getAttribute('data-id'))).toEqual(['lease:other', 'lease:mine'])
    expect(byClass('hist-row')).toHaveLength(0)
    expect(textOf(fakeDocument.body)).toContain('查看谁在什么时候使用过板子')
    expect(byClass('section-label')).toHaveLength(1)

    const mine = byClass('my-entry').find(row => row.getAttribute('data-id') === 'lease:mine')!
    await click(findAll(mine, element => element.nodeName === 'BUTTON')[0]!)
    expect(byClass('my-steps', mine).map(textOf)).toEqual([expect.stringContaining('复位')])

    await click(byClass('my-chip').find(chip => textOf(chip) === '只看失败')!)
    expect(byClass('my-entry').map(row => row.getAttribute('data-id'))).toEqual(['lease:mine'])
    expect(textOf(byClass('my-filter-label')[0]!)).toBe('只看失败')
    expect(textOf(byClass('hist-filter-summary')[0]!)).toContain('已筛选：只看失败')

    await typeInto(byClass('my-search')[0]!, 'nothing-matches')
    expect(textOf(fakeDocument.body)).toContain('没有匹配的历史记录。')
  })

  it('lays the whole page out anew with useHistoryPage and the parts', async () => {
    const urls = historyServer(true)
    function TablePage() {
      const page = useHistoryPage()
      if (!page.loaded) return h('p', null, '载入')
      return h('div', { className: 'my-history' },
        h(HistoryHeader),
        h('table', null, h('tbody', null, page.groups.flatMap(group => group.entries).map(entry =>
          h('tr', { key: entry.id, className: 'my-tr' }, h('td', null, entry.clock), h('td', null, entry.title))))),
        h(HistoryDay, { group: page.groups[0]!, isExpanded: page.isExpanded, onToggle: page.toggleEntry }),
        page.hasMore ? h(HistoryLoadMore, { loading: page.loadingMore, onLoadMore: page.loadMore }) : null)
    }
    setOverrides({ HistoryPage: TablePage })
    await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(byClass('my-tr')).toHaveLength(2))
    expect(byClass('page-title').map(textOf)).toEqual(['历史'])
    expect(byClass('hist-row')).toHaveLength(2)

    await click(button('加载更多'))
    await waitFor(() => expect(urls).toContain('/api/history?limit=100'))
  })

  it('renders the same markup when each part is overridden by BoardLab\'s own', async () => {
    historyServer(true)
    const first = await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(byClass('hist-row')).toHaveLength(2))
    const own = markup(first.container)
    await cleanup()

    historyServer(true)
    setOverrides(passThrough(sdk.HistoryHeader, sdk.HistoryToolbar, sdk.HistoryFilterMenu, sdk.HistoryDay, sdk.HistoryEntryRow,
      sdk.HistoryEntrySummary, sdk.HistoryLoadMore))
    const second = await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(byClass('hist-row')).toHaveLength(2))
    expect(markup(second.container)).toBe(own)
  })
})

const slot = (n: number, extra: Partial<Slot> = {}): Slot => ({
  slot: n, module: 'power', label: null, config: {}, device: null, confirmedAt: null, canReset: true, canFastboot: true, ...extra,
})
const proposal: Proposal = {
  id: 'p1', scanId: 's0', kind: 'new-board', board: null, slot: 2, summary: '槽位 2 发现新板', change: { name: '' }, status: 'pending',
}

function scanServer() {
  const posts: Array<{ url: string, body: unknown }> = []
  stubFetch((url, init) => {
    if (init.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body)) })
    if (url.includes('/api/scan/evidence')) return [{ slot: 1, kind: 'log', label: 'fastboot', body: 'OKAY', at: at('09:00') }]
    return {}
  })
  return posts
}

function scanShell(scan: Scan | null = null) {
  const confirms: ConfirmOptions[] = []
  const state = testState({
    slots: [slot(1), slot(2), slot(3, { canFastboot: false })],
    boards: [{ ...testBoard({ name: 'k3-a' }), slot: 1 }, { ...testBoard({ name: 'k3-c', holder: 'user:sam' }), slot: 3 }],
    proposals: [proposal],
    scan,
  })
  return { confirms, value: { state, confirm: (options: ConfirmOptions) => { confirms.push(options) } } }
}

describe('scan parts', () => {
  it('gives an override of the slot row and the proposal row their props, and their callbacks act', async () => {
    const posts = scanServer()
    const shell = scanShell()
    function Chip({ item, onToggle }: ScanSlotRowProps) {
      return h('button', { type: 'button', className: 'my-slot', 'aria-pressed': item.checked, disabled: item.disabled, onClick: onToggle },
        `${item.slot.slot} ${item.title} ${item.meta}`)
    }
    function Line({ proposal: item, name, onNameChange, onApply, canApply, kindLabel }: ProposalRowProps) {
      return h('div', { className: 'my-proposal' },
        h('span', null, `${item.slot} ${kindLabel}`),
        h('input', { className: 'my-name', value: name, onChange: (event: { target: { value: string } }) => onNameChange(event.target.value) }),
        h('button', { type: 'button', disabled: !canApply, onClick: onApply }, '收下'))
    }
    setOverrides({ ScanSlotRow: Chip, ProposalRow: Line })
    await render(inShell(h(ScanPage), shell.value))

    expect(byClass('my-slot').map(textOf)).toEqual(['1 k3-a', '2 槽位 2 空着 空槽位', '3 k3-c 只能复位，sam 在用'])
    expect(byClass('my-slot').map(item => item.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false'])
    expect(byClass('scan-slot-row')).toHaveLength(0)
    expect(textOf(fakeDocument.body)).toContain('k3-c 正被 sam 加锁，放锁后才能扫描')

    await click(byClass('my-slot')[1]!)
    expect(byClass('my-slot').map(item => item.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])

    expect(button('收下').getAttribute('disabled')).not.toBeNull()
    await typeInto(byClass('my-name')[0]!, 'mijia-2')
    await click(button('收下'))
    await waitFor(() => expect(posts).toEqual([{ url: '/api/proposals', body: { ids: ['p1'], decision: 'apply', names: { p1: 'mijia-2' } } }]))
  })

  it('gives an override of the result chips and the evidence their props', async () => {
    scanServer()
    const done: Scan = {
      id: 's1', holder: YOU, scope: [1], status: 'done', startedAt: at('09:00'), finishedAt: at('09:02'), message: null, steps: [],
      result: [{ slot: 1, board: 'k3-a', flags: ['串口没有输出'], chips: [
        { die: 'die0', serialPath: '/dev/ttyUSB0', downloadUsbPath: '1-2', usbId: null, product: 'K3', pending: false },
        { die: 'die1', serialPath: null, downloadUsbPath: null, usbId: null, product: null, pending: true },
      ] }],
    }
    function Pills({ chips, flags }: ScanResultChipsProps) {
      return h('ul', { className: 'my-pills' }, [...chips, ...flags].map(text => h('li', { key: text }, text)))
    }
    function Evidence({ items, loading, onToggle }: ScanEvidenceProps) {
      return h('div', { className: 'my-evidence' },
        h('button', { type: 'button', onClick: () => onToggle(true) }, '证据'),
        loading ? '…' : (items ?? []).map(item => h('pre', { key: item.at }, item.body)))
    }
    setOverrides({ ScanResultChips: Pills, ScanEvidence: Evidence })
    await render(inShell(h(ScanPage), scanShell(done).value))

    expect(findAll(byClass('my-pills')[0]!, element => element.nodeName === 'LI').map(textOf))
      .toEqual(['die0，串口 ttyUSB0，下载口 1-2', 'die1，待确认', '串口没有输出'])
    expect(textOf(byClass('scan-result-row')[0]!)).toContain('K3（已登记为 k3-a）')
    await click(button('证据'))
    await waitFor(() => expect(findAll(byClass('my-evidence')[0]!, element => element.nodeName === 'PRE').map(textOf)).toEqual(['OKAY']))
  })

  it('lays the whole page out anew with useScanPage and the parts', async () => {
    const posts = scanServer()
    const shell = scanShell()
    shell.value.state.boards = shell.value.state.boards.filter(board => !board.lease)
    function CompactScan() {
      const page = useScanPage()
      return h('div', { className: 'my-scan' },
        h(ScanHeader, { sub: page.sub }),
        h(ProposalSection, { proposals: page.proposals }),
        h('div', { className: 'my-slots' }, page.slots.map(item =>
          h(ScanSlotRow, { key: item.slot.slot, item, onToggle: () => page.toggleSlot(item.slot.slot) }))),
        h(ScanAction, {
          running: page.running, busy: page.busy, canStart: page.canStart, blockedReason: page.blockedReason,
          firmwareMissing: page.firmwareMissing, onStart: page.start, onCancel: page.cancel,
        }))
    }
    setOverrides({ ScanPage: CompactScan })
    await render(inShell(h(ScanPage), shell.value))
    expect(byClass('page-sub').map(textOf)).toEqual(['1 条待处理建议'])
    expect(byClass('scan-proposal-row')).toHaveLength(1)

    await click(byClass('scan-slot-row')[0]!)
    await click(button('开始扫描'))
    expect(shell.confirms.map(options => options.body)).toEqual([expect.stringContaining('将锁住槽位 2、3，')])
    await shell.confirms[0]!.run()
    expect(posts).toEqual([{ url: '/api/scan', body: { slots: [2, 3], confirmed: true } }])
  })

  it('renders the same markup when each part is overridden by BoardLab\'s own', async () => {
    scanServer()
    const running: Scan = {
      id: 's2', holder: YOU, scope: [1, 2], status: 'running', startedAt: at('09:00'), finishedAt: null, message: null, result: [],
      steps: [{ seq: 1, at: at('09:00'), slot: 1, kind: 'step', summary: '进入 fastboot', data: null }],
    }
    const first = await render(inShell(h(ScanPage), scanShell(running).value))
    const own = markup(first.container)
    await cleanup()

    scanServer()
    setOverrides(passThrough(sdk.ScanHeader, sdk.ProposalRow, sdk.ProposalBatchActions, sdk.ScanSlotSection, sdk.ScanSlotRow,
      sdk.ScanAction, sdk.ScanRunningSection))
    const second = await render(inShell(h(ScanPage), scanShell(running).value))
    expect(markup(second.container)).toBe(own)
    expect(textOf(second.container)).toContain('进入 fastboot')
  })
})

describe('debug parts', () => {
  it('gives an override of a section its title, text and buttons', async () => {
    const posts = scanServer()
    function Card({ title, description, children }: DebugSectionProps) {
      return h('section', { className: 'my-debug', title: description }, h('h3', null, title), children)
    }
    setOverrides({ DebugSection: Card })
    await render(inShell(h(DebugPage)))
    expect(byClass('my-debug').map(section => textOf(findAll(section, element => element.nodeName === 'H3')[0]!)))
      .toEqual(['1. BoardLab 本体版本模拟', '2. 模块市场新版本模拟', '3. 持锁校验与重置'])
    expect(textOf(fakeDocument.body)).toContain('当前模拟状态')
    await click(button('重置全部模拟状态'))
    await waitFor(() => expect(posts.map(post => post.url)).toEqual(['/api/preview/debug/reset']))
  })
})
