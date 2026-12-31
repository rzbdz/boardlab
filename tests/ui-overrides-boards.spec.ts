import { afterEach, describe, expect, it } from 'vitest'
import { button, buttons, cleanup, click, fakeDocument, findAll, h, render, textOf, typeInto, waitFor } from './helpers/ui-dom.ts'
import type { Proposal } from '../src/shared/types.ts'
import { builtin, setOverrides } from '../src/ui/frontend/overridable.tsx'
import * as ui from '../src/ui/frontend/sdk.ts'
import {
  BoardsPage,
  BoardSheet,
  type BoardCardActionsProps,
  type BoardEmptySlotRowProps,
  type BoardLockActionsProps,
  type BoardLogLinesProps,
  type BoardLogToolbarProps,
  type BoardQueueProps,
  type BoardsNoBoardsProps,
  type BoardsNoSlotsProps,
  type BoardSheetTab,
} from '../src/ui/frontend/sdk.ts'
import { chip, testBoard, YOU } from './helpers/ui-boards.ts'
import { activeTab, at, BOARDS, boardd, byClass, card, page, sheetTitle, state, tab } from './helpers/ui-boards-page.ts'
import { inShell, testState } from './helpers/ui-shell.ts'
import { docsExample, ModernBoardsPage } from './ui-overrides-boards.types.tsx'

afterEach(async () => {
  await cleanup()
  setOverrides({})
})

describe('the parts of the boards page', () => {
  it('renders the card of docs/frontend.md, which opens the sheet and the console, and leaves the rest of the page', async () => {
    boardd()
    setOverrides(docsExample.components)
    await page()

    expect(byClass('my-card').map(element => textOf(findAll(element, e => e.nodeName === 'H3')[0]!))).toEqual(['a', 'b', 'c', 'd'])
    expect(byClass('board-card')).toEqual([])
    expect(byClass('page-title').map(textOf)).toEqual(['板子'])
    expect(byClass('board-group-label').map(textOf)).toEqual(['本机工作台'])
    expect(findAll(fakeDocument.body, element => element.getAttribute('role') === 'tablist').map(element => element.getAttribute('aria-label'))).toEqual(['槽位视图'])

    await click(byClass('my-card')[0]!)
    expect(sheetTitle()).toEqual(['a'])
    expect(activeTab()).toEqual(['概览'])
    await click(button('关闭'))

    // On your board 打开 and the card both open the console.
    await click(buttons('打开', byClass('my-card')[1]!)[0]!)
    expect(sheetTitle()).toEqual(['b'])
    expect(activeTab()).toEqual(['控制台'])
  })

  it('gives an override of the card actions the action and the menu, and its 拿锁 takes the lock', async () => {
    const { sent } = boardd()
    const seen: BoardCardActionsProps[] = []
    setOverrides({
      BoardCardActions: (props: BoardCardActionsProps) => {
        seen.push(props)
        return h('div', { className: 'my-actions' },
          h('button', { type: 'button', disabled: props.action.disabled, onClick: props.action.run }, `做：${props.action.label}`),
          h(builtin(ui.BoardMoreMenu), { board: props.board, items: props.menu }))
      },
    })
    await page()

    const last = new Map(seen.map(props => [props.board.name, props]))
    expect([...last.values()].map(props => [props.board.name, props.action.kind, props.action.label, props.action.disabled])).toEqual([
      ['a', 'lock', '拿锁', false],
      ['b', 'console', '控制台', false],
      ['c', 'unqueue', '退出排队', false],
      ['d', 'lock', '拿锁', false],
    ])
    expect(last.get('b')!.menu.flatMap(item => item.kind === 'separator' || item.kind === 'section' ? [] : [item.label])).toEqual(['查看详情', '打开控制台', '复位', '进入 fastboot', '放锁给 alice'])
    // The rest of the card stays BoardLab's.
    expect(findAll(card('a'), element => element.getAttribute('class') === 'board-name').map(textOf)).toEqual(['a'])

    await click(button('做：拿锁', card('a')))
    expect(byClass('modal-title').map(textOf)).toEqual(['拿锁 a'])
    await typeInto(findAll(fakeDocument.body, element => element.getAttribute('id') === 'board-prompt-input')[0]!, '调试')
    await click(button('拿锁', byClass('modal-actions')[0]!))
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/lock', body: { board: 'a', purpose: '调试' } }]))

    await click(button('做：退出排队', card('c')))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'POST', path: '/api/unqueue', body: { board: 'c' } }))
  })

  it('gives the header, tabs, groups and empty states their props and acts through them', async () => {
    boardd()
    const navigated: string[] = []
    setOverrides({
      BoardsHeader: (props: ui.BoardsHeaderProps) => h('header', { className: 'my-head' }, `${props.summary ?? ''}|${props.proposals}`,
        h('button', { type: 'button', onClick: props.onOpenProposals }, '建议')),
      BoardsTabs: (props: ui.BoardsTabsProps) => h('nav', null, props.tabs.map(item =>
        h('button', { key: item.key, type: 'button', 'aria-pressed': item.key === props.value, onClick: () => props.onChange(item.key) }, `${item.label}${item.count}`))),
      BoardHostGroup: (props: ui.BoardHostGroupProps) => h('section', { className: 'my-group', 'data-key': props.group.key }, props.children),
      BoardsNoBoards: (props: BoardsNoBoardsProps) => h('button', { type: 'button', onClick: props.view === 'local' ? props.onOpenScan : props.onOpenModules }, `空：${props.view}`),
      BoardEmptySlotRow: (props: BoardEmptySlotRowProps) => h('button', { type: 'button', className: 'my-slot', onClick: props.onOpenScan }, `${props.slot.slot}:${props.hint}`),
      BoardsNoSlots: (props: BoardsNoSlotsProps) => h('button', { type: 'button', onClick: props.onOpenModules }, '没有槽位'),
    })
    const proposals = [{ id: 'p1' } as unknown as Proposal]
    const { rerender } = await render(inShell(h(BoardsPage), { state: state({ proposals }), navigate: section => navigated.push(section) }))

    expect(byClass('my-head').map(textOf)).toEqual(['3 块空闲，你正在用 1 块|1建议'])
    expect(findAll(fakeDocument.body, element => element.getAttribute('aria-pressed') !== null).map(textOf)).toEqual(['本地槽位4', '远端插槽1', '空槽位1'])
    expect(byClass('my-group').map(element => element.getAttribute('data-key'))).toEqual(['local'])
    expect(byClass('board-card')).toHaveLength(4)
    await click(button('建议'))
    await click(button('远端插槽1'))
    expect(navigated).toEqual(['scan', 'boards'])

    await rerender(inShell(h(BoardsPage), { state: state(), subRoute: 'empty', navigate: section => navigated.push(section) }))
    expect(byClass('my-slot').map(textOf)).toEqual(['5:接上板子后扫描即可登记'])
    await click(byClass('my-slot')[0]!)

    await rerender(inShell(h(BoardsPage), { state: state({ boards: [BOARDS[4]!] }), subRoute: 'local', navigate: section => navigated.push(section) }))
    await click(button('空：local'))

    await rerender(inShell(h(BoardsPage), { state: testState(), navigate: section => navigated.push(section) }))
    expect(byClass('my-head').map(textOf)).toEqual(['|0建议'])
    await click(button('没有槽位'))
    expect(navigated).toEqual(['scan', 'boards', 'scan', 'scan', 'modules'])
  })

  it('gives sheet sections their props: the queue, and lock buttons that release the lock', async () => {
    const { sent } = boardd()
    const queues: BoardQueueProps[] = []
    setOverrides({
      BoardQueue: (props: BoardQueueProps) => {
        queues.push(props)
        return h('ol', { className: 'my-queue' }, props.entries.map(entry => h('li', { key: entry.waiter.id }, `${entry.position}.${entry.who.label}:${entry.purpose}`)))
      },
      BoardLockActions: (props: BoardLockActionsProps) => h('div', { className: 'my-lock' }, props.actions.map(action =>
        h('button', { key: action.kind, type: 'button', disabled: action.disabled, onClick: action.run }, `锁：${action.label}`))),
    })
    await page()

    await click(card('b'))
    expect(activeTab()).toEqual(['控制台'])
    await click(tab('概览'))
    expect(byClass('my-queue').map(textOf)).toEqual(['1.alice:等待使用'])
    expect(queues.at(-1)!.board.name).toBe('b')
    // The facts and the frame stay BoardLab's.
    expect(byClass('kv-label').map(textOf)).toEqual(['状态', '用途', '模式'])
    expect(sheetTitle()).toEqual(['b'])

    await click(button('锁：放锁给 alice'))
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/unlock', body: { board: 'b' } }]))
  })

  it('gives the log parts the dies, the lines and 刷新', async () => {
    const { calls } = boardd(['boot ok', 'login:', 'BOOT again'])
    const toolbars: BoardLogToolbarProps[] = []
    setOverrides({
      BoardLogToolbar: (props: BoardLogToolbarProps) => {
        toolbars.push(props)
        return h('button', { type: 'button', className: 'my-refresh', disabled: props.loading, onClick: props.onRefresh }, `刷新 ${props.dies.join(',')}`)
      },
      BoardLogLines: (props: BoardLogLinesProps) => h('ol', { className: 'my-lines' }, props.lines.map(line => h('li', { key: line.number }, `${line.number}:${line.line}`))),
    })
    const board = at(testBoard({ name: 'b', holder: YOU, chips: [chip('die0'), chip('die1')] }), 2)
    const noop = () => {}
    await render(inShell(h(BoardSheet, { board, tab: 'logs' as BoardSheetTab, onTabChange: noop, onClose: noop, onPrompt: noop }), { state: state({ boards: [board] }) }))

    await waitFor(() => expect(byClass('my-lines').map(textOf)).toEqual(['1:boot ok2:login:3:BOOT again']))
    expect(toolbars.at(-1)).toMatchObject({ dies: ['die0', 'die1'], die: 'die0', loading: false })
    const logReads = () => calls.filter(call => call.url.includes('/api/log')).length
    expect(logReads()).toBe(1)
    await click(byClass('my-refresh')[0]!)
    await waitFor(() => expect(logReads()).toBe(2))

    // The search stays BoardLab's and filters what the override shows.
    await typeInto(findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '搜索日志')[0]!, 'boot')
    expect(byClass('my-lines').map(textOf)).toEqual(['1:boot ok3:BOOT again'])
    await typeInto(findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '搜索日志')[0]!, 'nothing')
    expect(byClass('board-log-empty').map(textOf)).toEqual(['没有匹配的日志。'])
  })

  it('runs a whole page written with useBoardsPage and the parts: filters, layouts, a sheet with a side column', async () => {
    const { sent } = boardd()
    setOverrides({ BoardsPage: ModernBoardsPage })
    await page()

    expect(byClass('modern')).toHaveLength(1)
    expect(byClass('board-card').map(element => element.getAttribute('data-board'))).toEqual(['a', 'b', 'c', 'd'])
    await click(button('mine'))
    expect(byClass('board-card').map(element => element.getAttribute('data-board'))).toEqual(['b'])
    await click(button('attention'))
    expect(byClass('board-card').map(element => element.getAttribute('data-board'))).toEqual(['d'])
    await click(button('free'))
    await click(button('list'))
    const rows = findAll(fakeDocument.body, element => element.nodeName === 'TR')
    expect(rows.map(row => textOf(row))).toEqual(['1a空闲拿锁'])
    await click(button('all'))
    await click(button('hosts'))
    expect(findAll(fakeDocument.body, element => element.nodeName === 'H2').map(textOf)).toEqual(['本机工作台'])

    // BoardLab's card opens the sheet of this page, which puts the facts beside the console.
    await click(card('b'))
    expect(sheetTitle()).toEqual(['b'])
    expect(byClass('modern-side')).toHaveLength(1)
    expect(byClass('console-box')).toHaveLength(1)
    expect(findAll(byClass('modern-side')[0]!, element => element.getAttribute('class') === 'kv-label').map(textOf)).toEqual(['状态', '用途', '模式'])
    await click(button('放锁给 alice', byClass('modern-side')[0]!))
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/unlock', body: { board: 'b' } }]))
  })
})
