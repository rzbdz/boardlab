import { afterEach, describe, expect, it } from 'vitest'
import { button, cleanup, click, fakeDocument, FakeEventSource, findAll, h, loadFrame, openPageAt, press, pressInFrame, render, stubFetch, tabLabels, textOf, type FakeElement } from './helpers/ui-dom.ts'
import type { Board, ModuleInfo } from '../src/shared/types.ts'
import { boardConsoleTabs, boardDetailStage, resolveBoardConsole } from '../src/ui/features/boards/boardConsole.ts'
import { boardArtwork, boardCardInitials, boardCardPalette, groupBoardsByHost } from '../src/ui/features/boards/boardState.ts'
import { BoardsPage } from '../src/ui/features/boards/BoardsPage.tsx'
import { BoardSheet } from '../src/ui/features/boards/BoardSheet.tsx'
import { Dialog } from '../src/ui/components/Dialog.tsx'
import type { BoardSheetTab } from '../src/ui/features/boards/boardConsole.ts'
import { chip, moduleInfo, testBoard, YOU } from './helpers/ui-boards.ts'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(cleanup)

// Names sort against the order the tabs must have, so a sort by name alone puts them the wrong way round.
const VIEWER = moduleInfo('aa-viewer', { view: true })
const BACKEND_VIEW = moduleInfo('zz-backend', { view: true, backend: true })

describe('board console tabs', () => {
  it('puts the console backend first whatever the module names', () => {
    const tabs = boardConsoleTabs([VIEWER, BACKEND_VIEW], true)
    expect(tabs.map(tab => tab.key)).toEqual(['console:zz-backend', 'console:aa-viewer'])
  })
})

const NO_MODULES: ModuleInfo[] = []
const BACKEND = [moduleInfo('backend', { backend: true })]
const VIEW = [moduleInfo('viewer', { view: '串口终端' })]
const DISABLED = [moduleInfo('backend', { backend: true, enabled: false }), moduleInfo('viewer', { view: true, enabled: false })]
const NO_READ = { consoleRead: false, control: true, ramBoot: true, flash: true, steal: false }
const offline = [chip('die0', false)]

interface Card {
  button: { label: string, disabled: boolean, title: string | null }
  menu: Array<{ label: string, disabled: boolean, title: string | null }>
}

const isMenuItem = (element: { getAttribute: (name: string) => string | null }) => element.getAttribute('role') === 'menuitem'

/** Renders the boards page and reads each card's button and `⋯` menu as a person sees them. */
async function cards(boards: Board[], modules: ModuleInfo[], subRoute = ''): Promise<Record<string, Card>> {
  stubFetch(() => ({}))
  const { container } = await render(inShell(h(BoardsPage), { state: testState({ boards }), modules, subRoute }))
  const result: Record<string, Card> = {}
  for (const card of findAll(container, element => element.getAttribute('data-board') !== null)) {
    const name = card.getAttribute('data-board')!
    const [actions] = findAll(card, element => element.getAttribute('class') === 'board-actions')
    const primary = actions!.childNodes[0] as typeof card
    const more = button(`${name} 更多操作`, card)
    await click(more)
    const menu = findAll(fakeDocument.body, isMenuItem).map(item => ({
      label: textOf(item), disabled: item.hasAttribute('disabled'), title: item.getAttribute('title'),
    }))
    await click(more)
    result[name] = { button: { label: textOf(primary), disabled: primary.hasAttribute('disabled'), title: primary.getAttribute('title') }, menu }
  }
  return result
}

const labels = (card: Card | undefined) => card!.menu.map(item => item.label)
const enabled = (label: string) => ({ label, disabled: false, title: null })

describe('board cards', () => {
  it('open the console of a board you hold, or keep 放锁 when nothing can explain a closed console', async () => {
    for (const modules of [NO_MODULES, DISABLED]) {
      const page = await cards([
        testBoard({ name: 'online', holder: YOU }),
        testBoard({ name: 'offline', holder: YOU, chips: offline }),
        testBoard({ name: 'waited', holder: YOU, waiters: ['user:alice'] }),
      ], modules)
      expect(page.online!.button).toEqual(enabled('控制台'))
      expect(page.online!.menu).toContainEqual(enabled('打开控制台'))
      expect(labels(page.online)).toContain('放锁')
      expect(page.offline!.button).toEqual(enabled('放锁'))
      expect(labels(page.offline)).not.toContain('打开控制台')
      expect(labels(page.offline)).not.toContain('放锁')
      expect(labels(page.waited)).toContain('放锁给 alice')
      await cleanup()
    }
  })

  it('show a disabled console with its reason when a console module is enabled', async () => {
    const page = await cards([testBoard({ name: 'offline', holder: YOU, chips: offline })], BACKEND)
    const reason = { label: '控制台', disabled: true, title: '没有在线的串口' }
    expect(page.offline!.button).toEqual(reason)
    expect(page.offline!.menu).toContainEqual({ ...reason, label: '打开控制台' })
    expect(labels(page.offline)).toContain('放锁')
  })

  it('name the console after the module view and explain a remote board without console permission', async () => {
    const page = await cards([
      testBoard({ name: 'readable', holder: YOU, remote: {} }),
      testBoard({ name: 'denied', holder: YOU, remote: { permissions: NO_READ } }),
      testBoard({ name: 'gone', holder: YOU, remote: { connected: false } }),
    ], VIEW, 'remote')
    expect(page.readable!.button).toEqual(enabled('串口终端'))
    expect(page.denied!.button).toEqual({ label: '串口终端', disabled: true, title: '该 Token 未授予串口权限' })
    expect(page.gone!.button).toEqual({ label: '串口终端', disabled: true, title: '没有在线的串口' })
  })

  it('open a readable remote console without a console module, and keep 放锁 without permission', async () => {
    const page = await cards([
      testBoard({ name: 'readable', holder: YOU, remote: {} }),
      testBoard({ name: 'denied', holder: YOU, remote: { permissions: NO_READ } }),
    ], NO_MODULES, 'remote')
    expect(page.readable!.button).toEqual(enabled('控制台'))
    expect(page.denied!.button).toEqual(enabled('放锁'))
    expect(labels(page.denied)).not.toContain('打开控制台')
  })

  it('keep the lock actions of boards you do not hold', async () => {
    const page = await cards([
      testBoard({ name: 'free' }),
      testBoard({ name: 'taken', holder: 'user:alice' }),
      testBoard({ name: 'queued', holder: 'user:alice', waiters: [YOU], chips: offline }),
    ], BACKEND)
    expect(page.free!.button).toEqual(enabled('拿锁'))
    expect(labels(page.free)).toEqual(['查看详情', '打开控制台', '拿锁'])
    expect(page.taken!.button).toEqual(enabled('排队'))
    expect(labels(page.taken)).toEqual(['查看详情', '打开控制台', '排队', '抢锁'])
    expect(page.queued!.button).toEqual(enabled('退出排队'))
    expect(page.queued!.menu).toContainEqual({ label: '打开控制台', disabled: true, title: '没有在线的串口' })
  })
})

const sheetTabs = () => tabLabels('b 视图')
const activeTab = () => textOf(findAll(fakeDocument.body, element => element.getAttribute('role') === 'tab' && element.getAttribute('aria-selected') === 'true')[0]!.childNodes[0]!)

describe('board sheet', () => {
  it('opens on the console from the card of a board you hold, with one tab per console view', async () => {
    openPageAt('/lab/')
    stubFetch(() => ({ lines: [] }))
    const board = testBoard({ holder: YOU })
    await render(inShell(h(BoardsPage), { state: testState({ boards: [board] }), modules: [VIEWER, BACKEND_VIEW] }))
    await click(findAll(fakeDocument.body, element => element.getAttribute('data-board') === 'b')[0]!)
    expect(sheetTabs()).toEqual(['概览', 'zz-backend', 'aa-viewer', '日志', '连接'])
    expect(activeTab()).toBe('zz-backend')
    const [frame] = findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')
    expect(frame!.getAttribute('src')).toBe('/lab/api/modules/zz-backend/ui/index.html?board=b&theme=light')
  })

  it('offers the built-in console, streamed below the base path, when no console view is enabled', async () => {
    openPageAt('/lab/')
    stubFetch(() => ({ lines: [] }))
    const board = testBoard({ holder: YOU })
    const modules = [...BACKEND, moduleInfo('off-view', { view: true, enabled: false })]
    await render(inShell(h(BoardsPage), { state: testState({ boards: [board] }), modules }))
    await click(button('控制台'))
    expect(sheetTabs()).toEqual(['概览', '控制台', '日志', '连接'])
    expect(activeTab()).toBe('控制台')
    expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toEqual([])
    expect(FakeEventSource.opened.map(source => source.url)).toEqual(['/lab/api/console?board=b&die=die0'])
  })

  it('opens on 概览 from the card of a board you hold whose console cannot be opened', async () => {
    stubFetch(() => ({ lines: [] }))
    const board = testBoard({ holder: YOU, chips: offline })
    await render(inShell(h(BoardsPage), { state: testState({ boards: [board] }), modules: BACKEND }))
    await click(findAll(fakeDocument.body, element => element.getAttribute('data-board') === 'b')[0]!)
    expect(sheetTabs()).toEqual(['概览', '连接'])
    expect(activeTab()).toBe('概览')
  })

  async function sheet(board: Board, tab: BoardSheetTab, modules: ModuleInfo[] = NO_MODULES) {
    stubFetch(() => ({ lines: [] }))
    await render(inShell(h(BoardSheet, { board, tab, onTabChange: () => {}, onClose: () => {}, onPrompt: () => {} }), { state: testState({ boards: [board] }), modules }))
  }

  it('offers neither console nor 日志 for a board whose serial cannot be read, and shows 概览 instead', async () => {
    await sheet(testBoard({ holder: YOU, chips: offline }), 'console', [VIEWER])
    expect(sheetTabs()).toEqual(['概览', '连接'])
    expect(activeTab()).toBe('概览')
    expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toEqual([])
    await cleanup()

    await sheet(testBoard({ remote: { permissions: NO_READ } }), 'logs')
    expect(sheetTabs()).toEqual(['概览', '连接'])
    expect(activeTab()).toBe('概览')
  })

  it('falls back to the first console for a console view that went away', async () => {
    await sheet(testBoard({ holder: YOU }), 'console:removed', [VIEWER])
    expect(sheetTabs()).toEqual(['概览', '控制台', '日志', '连接'])
    expect(activeTab()).toBe('控制台')
  })
})

describe('board card keys', () => {
  const card = () => findAll(fakeDocument.body, element => element.getAttribute('data-board') === 'b')[0]!

  async function freeBoard() {
    stubFetch(() => ({ lines: [] }))
    await render(inShell(h(BoardsPage), { state: testState({ boards: [testBoard()] }) }))
  }

  it('open the sheet with Enter or Space pressed on the card itself', async () => {
    for (const key of ['Enter', ' ']) {
      await freeBoard()
      const event = await press(card(), key)
      expect(sheetTabs()).toContain('概览')
      expect(activeTab()).toBe('概览')
      expect(event.defaultPrevented).toBe(true)
      await cleanup()
    }
  })

  it('leave Enter and Space on 拿锁, the ⋯ button and a menu item to that control', async () => {
    await freeBoard()
    const more = button('b 更多操作')
    for (const key of ['Enter', ' ']) {
      for (const control of [button('拿锁'), more]) {
        const event = await press(control, key)
        expect(event.defaultPrevented).toBe(false)
        expect(sheetTabs()).toEqual([])
      }
    }
    await click(more)
    const items = findAll(fakeDocument.body, isMenuItem)
    expect(items.map(textOf)).toContain('拿锁')
    for (const key of ['Enter', ' ']) {
      for (const item of items) {
        const event = await press(item, key)
        expect(event.defaultPrevented).toBe(false)
        expect(sheetTabs()).toEqual([])
      }
    }
  })
})

describe('Escape in a module console', () => {
  const frame = (): FakeElement => findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')[0]!

  /** The board sheet on the console view of `viewer`, counting how often it is asked to close. */
  async function consoleSheet() {
    stubFetch(() => ({ lines: [] }))
    const board = testBoard({ holder: YOU })
    const closed = { count: 0 }
    const sheetOn = (tab: BoardSheetTab) => inShell(
      h(BoardSheet, { board, tab, onTabChange: () => {}, onClose: () => { closed.count += 1 }, onPrompt: () => {} }),
      { state: testState({ boards: [board] }), modules: VIEW },
    )
    const view = await render(sheetOn('console:viewer'))
    return { closed, frame: frame(), showTab: (tab: BoardSheetTab) => view.rerender(sheetOn(tab)) }
  }

  it('closes the sheet on an Escape the view left alone', async () => {
    const { closed, frame } = await consoleSheet()
    await loadFrame(frame)
    const event = await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(1)
    expect(event.defaultPrevented).toBe(false)
  })

  it('leaves an Escape the view handled, one being composed, and every other key in the frame', async () => {
    const { closed, frame } = await consoleSheet()
    // The view's own handler, there before the frame finishes loading: a terminal sending Escape to the board.
    frame.contentWindow!.addEventListener('keydown', event => {
      if ((event as unknown as { key: string }).key === 'Escape' && (event as unknown as { sendToBoard?: boolean }).sendToBoard) event.preventDefault()
    })
    await loadFrame(frame)
    await pressInFrame(frame, 'Escape', { sendToBoard: true })
    await pressInFrame(frame, 'Escape', { isComposing: true })
    for (const key of ['Enter', 'a', 'ArrowDown', 'Tab']) await pressInFrame(frame, key)
    expect(closed.count).toBe(0)
    await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(1)
  })

  it('does nothing before the frame has loaded, and forwards once after every later load', async () => {
    const { closed, frame } = await consoleSheet()
    await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(0)
    await loadFrame(frame)
    await loadFrame(frame)
    await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(1)
  })

  it('stops listening when the console goes away', async () => {
    const { closed, frame, showTab } = await consoleSheet()
    await loadFrame(frame)
    await showTab('overview')
    expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toEqual([])
    await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(0)
  })

  it('loads a frame whose window cannot be reached', async () => {
    const { closed, frame } = await consoleSheet()
    frame.contentWindow!.addEventListener = () => { throw new Error('SecurityError') }
    await loadFrame(frame)
    await loadFrame(frame)
    expect(closed.count).toBe(0)
    expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toHaveLength(1)
  })

  it('closes only a dialog open over the sheet', async () => {
    const { closed, frame } = await consoleSheet()
    await loadFrame(frame)
    let dialogClosed = 0
    const dialog = await render(h(Dialog, { title: '拿锁 b', onClose: () => { dialogClosed += 1 }, actions: null }))
    await pressInFrame(frame, 'Escape')
    expect(dialogClosed).toBe(1)
    expect(closed.count).toBe(0)
    await dialog.rerender(h('div'))
    await pressInFrame(frame, 'Escape')
    expect(closed.count).toBe(1)
  })
})

describe('board card presentation', () => {
  it('maps board detail tabs to stable desktop workbench stages', () => {
    expect(boardDetailStage('overview')).toBe('overview')
    expect(boardDetailStage('console')).toBe('console')
    expect(boardDetailStage('console:serial')).toBe('console')
    expect(boardDetailStage('logs')).toBe('logs')
    expect(boardDetailStage('conn')).toBe('connection')
  })

  it('creates stable Modern card initials and falls back for non-Latin names', () => {
    const board = { name: 'USBTEST-Master-k1-s1' } as never
    expect(boardCardInitials(board, '7')).toBe('US')
    expect(boardCardInitials({ name: '板子一号' } as never, '7')).toBe('7')
  })

  it('maps public product identity to independent artwork and protects against SoC collisions', () => {
    expect(boardArtwork('k1-x MUSE-Card', 'k1').key).toBe('compute')
    expect(boardArtwork('k3 COM260-GPIO', 'k3').key).toBe('carrier')
    expect(boardArtwork('k1 EVB', 'k1').key).toBe('generic')
    expect(boardArtwork('unknown product', 'k3').key).toBe('generic')
    expect(boardArtwork(null).icon).toBe('assets/board-generic.svg')
  })

  it('assigns stable colourful identity palettes and groups cards by host', () => {
    const boards = [
      { name: 'slot-2', slot: 2, remote: null },
      { name: 'slot-1', slot: 1, remote: null },
      { name: 'remote', slot: null, remote: { peerLabel: 'USBTEST-MASTER', remoteSlot: 1 } },
    ] as never
    expect(boardCardPalette(boards[0])).toMatch(/^palette-[1-6]$/)
    expect(boardCardPalette(boards[0])).toBe(boardCardPalette(boards[0]))
    expect(groupBoardsByHost(boards).map(group => [group.label, group.boards.map(board => board.name)])).toEqual([
      ['USBTEST-MASTER', ['remote']],
      ['本机工作台', ['slot-1', 'slot-2']],
    ])
  })

  it('offers the built-in live console for readable serial without an enabled console view', () => {
    const tabs = boardConsoleTabs([moduleInfo('backend', { backend: true }), moduleInfo('disabled', { enabled: false, view: true })], true)
    expect(tabs).toEqual([{ key: 'console', label: '控制台' }])
    expect(resolveBoardConsole(tabs, 'console:removed')?.key).toBe('console')
    expect(resolveBoardConsole(tabs, 'logs')).toBeUndefined()
  })

  it('does not expose a console when serial cannot be read', () => {
    const tabs = boardConsoleTabs([moduleInfo('viewer', { view: true })], false)
    expect(tabs).toEqual([])
    expect(resolveBoardConsole(tabs, 'console:viewer')).toBeUndefined()
  })
})
