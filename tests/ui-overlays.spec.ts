import { afterEach, describe, expect, it } from 'vitest'
import {
  act, button, cleanup, click, dispatch, fakeDocument, FakeEvent, findAll, h, loadFrame, openPageAt, pressFocused, pressInFrame,
  render, stubFetch, textOf, typeInto, waitFor, type FakeElement,
} from './helpers/ui-dom.ts'
import type { MarketModule, State } from '../src/shared/types.ts'
import { App } from '../src/ui/app/App.tsx'
import { Dialog } from '../src/ui/components/Dialog.tsx'
import { Sheet } from '../src/ui/components/Sheet.tsx'
import { BoardsPage } from '../src/ui/features/boards/BoardsPage.tsx'
import { SourcePickerDialog } from '../src/ui/features/modules/SourcePickerDialog.tsx'
import { moduleInfo, testBoard, YOU } from './helpers/ui-boards.ts'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(cleanup)

const focused = () => fakeDocument.activeElement
const dialogs = () => findAll(fakeDocument.body, element => element.getAttribute('role') === 'dialog')
const dialog = (label: string) => dialogs().find(element => element.getAttribute('aria-label') === label)
const menus = () => findAll(fakeDocument.body, element => element.getAttribute('role') === 'menu')
const boardCard = (name = 'b') => findAll(fakeDocument.body, element => element.getAttribute('data-board') === name)[0]!
const moduleCard = (id: string) => findAll(fakeDocument.body, element => element.getAttribute('data-module-id') === id)[0]!
const frame = () => findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')[0]!

/** Focuses `target` and activates it, as Enter or a click on a button does. */
async function activate(target: FakeElement): Promise<void> {
  target.focus()
  await click(target)
}

async function pressComposing(key: string): Promise<void> {
  await act(async () => dispatch(focused(), new FakeEvent('keydown', true, { key, isComposing: true, keyCode: 229 })))
}

/** A boardd for the whole page: one free board that becomes yours on 拿锁, and the installed `modules`. */
function boardd(modules = [moduleInfo('viewer')]) {
  const server = { locked: false, uninstalled: 0 }
  stubFetch((url, init) => {
    const path = new URL(url, 'http://boardd.test').pathname
    if (path === '/api/state') return testState({ boards: [testBoard({ holder: server.locked ? YOU : null })] }) satisfies State
    if (path === '/api/modules') return { modules }
    if (path === '/api/modules/market') return { modules: [] }
    if (path === '/api/modules/sources') return { sources: [] }
    if (path === '/api/lock' && init.method === 'POST') server.locked = true
    if (path === '/api/modules/uninstall') server.uninstalled += 1
    if (path === '/api/lock') return { lease: null, token: null, gateToken: null, queued: null }
    return {}
  })
  return server
}

async function openApp(hash = '') {
  openPageAt('/')
  history.replaceState(null, '', hash)
  const server = boardd()
  await render(h(App))
  return server
}

describe('focus after a dialog closes', () => {
  it('goes back to 拿锁 on the card after Escape, 取消, × and the backdrop', async () => {
    await openApp()
    await waitFor(() => expect(boardCard()).toBeDefined())
    const lock = button('拿锁', boardCard())
    const closers: Array<[string, () => Promise<unknown>]> = [
      ['Escape', () => pressFocused('Escape')],
      ['取消', () => click(button('取消', dialog('拿锁 b')))],
      ['×', () => click(button('关闭', dialog('拿锁 b')))],
      ['backdrop', () => act(async () => dispatch(dialog('拿锁 b')!.parentElement!, new FakeEvent('mousedown', true, { button: 0 })))],
    ]
    for (const [name, close] of closers) {
      await activate(lock)
      expect(focused().nodeName, name).toBe('INPUT')
      expect(dialog('拿锁 b')!.contains(focused()), name).toBe(true)
      await close()
      expect(dialogs(), name).toEqual([])
      expect(focused(), name).toBe(lock)
    }
  })

  it('goes to the card when 拿锁 is disabled by the lock it took, and stays there when the button changes', async () => {
    const server = await openApp()
    await waitFor(() => expect(boardCard()).toBeDefined())
    await activate(button('拿锁', boardCard()))
    await typeInto(focused(), '调试')
    await click(button('拿锁', dialog('拿锁 b')))
    expect(dialogs()).toEqual([])
    expect(focused()).toBe(boardCard())
    await waitFor(() => expect(server.locked).toBe(true))
    await waitFor(() => expect(textOf(boardCard())).toContain('控制台'))
    expect(focused()).toBe(boardCard())
  })

  it('goes back to ⋯ after a dialog its menu opened', async () => {
    stubFetch(() => ({ lines: [] }))
    await render(inShell(h(BoardsPage), { state: testState({ boards: [testBoard()] }) }))
    const more = button('b 更多操作')
    await activate(more)
    await pressFocused('End')
    expect(textOf(focused())).toBe('拿锁')
    await click(focused())
    expect(dialog('拿锁 b')!.contains(focused())).toBe(true)
    await pressFocused('Escape')
    expect(dialogs()).toEqual([])
    expect(focused()).toBe(more)
  })

  it('takes the focus into a confirm dialog over a module sheet and goes back through both', async () => {
    const server = await openApp('#modules')
    await waitFor(() => expect(moduleCard('viewer')).toBeDefined())
    const card = moduleCard('viewer')
    card.focus()
    await pressFocused('Enter')
    const sheet = dialog('viewer')!
    expect(focused()).toBe(sheet)

    const uninstall = button('卸载', sheet)
    await activate(uninstall)
    const confirm = dialog('卸载 viewer')!
    expect(focused()).toBe(confirm)
    await pressFocused('Enter')
    expect(dialog('卸载 viewer')).toBeDefined()
    expect(server.uninstalled).toBe(0)

    await pressFocused('Escape')
    expect(dialog('卸载 viewer')).toBeUndefined()
    expect(dialog('viewer')).toBe(sheet)
    expect(focused()).toBe(uninstall)

    await pressFocused('Escape')
    expect(dialogs()).toEqual([])
    expect(focused()).toBe(card)
    expect(server.uninstalled).toBe(0)
  })

  it('goes back to the card from the console frame of a board sheet', async () => {
    stubFetch(() => ({ lines: [] }))
    const board = testBoard({ holder: YOU })
    await render(inShell(h(BoardsPage), { state: testState({ boards: [board] }), modules: [moduleInfo('viewer', { view: '串口终端' })] }))
    const card = boardCard()
    card.focus()
    await pressFocused('Enter')
    const sheet = dialog('b')!
    expect(sheet).toBeDefined()
    frame().contentWindow!.addEventListener('keydown', event => {
      const key = event as unknown as { key: string, sendToBoard?: boolean }
      if (key.key === 'Escape' && key.sendToBoard) event.preventDefault()
    })
    await loadFrame(frame())
    frame().focus()

    await pressInFrame(frame(), 'Escape', { sendToBoard: true })
    expect(dialog('b')).toBe(sheet)
    expect(focused()).toBe(frame())

    await pressInFrame(frame(), 'Escape')
    expect(dialogs()).toEqual([])
    expect(focused()).toBe(card)
  })

  it('keeps the focus on what has it while the dialog renders again', async () => {
    const opener = h('button', { type: 'button', 'aria-label': '打开' })
    const view = await render(h('div', null, opener))
    button('打开').focus()
    const prompt = (round: number) => h('div', null, opener, h(Dialog, {
      title: '确认',
      description: `第 ${round} 次`,
      onClose: () => {},
      actions: h('button', { type: 'button' }, '取消'),
      children: h('input', { autoFocus: true, 'aria-label': '用途' }),
    }))
    await view.rerender(prompt(0))
    const input = findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '用途')[0]!
    expect(focused()).toBe(input)
    await view.rerender(prompt(1))
    expect(focused()).toBe(input)
    button('取消').focus()
    await view.rerender(prompt(2))
    expect(focused()).toBe(button('取消'))
    await view.rerender(h('div', null, opener))
    expect(focused()).toBe(button('打开'))
  })

  it('leaves the focus where the person put it outside the dialog', async () => {
    const page = (open: boolean) => h('div', null,
      h('button', { type: 'button', 'aria-label': '打开' }),
      h('button', { type: 'button', 'aria-label': '别处' }),
      open && h(Dialog, { title: '确认', onClose: () => {}, actions: null }),
    )
    const view = await render(page(false))
    button('打开').focus()
    await view.rerender(page(true))
    expect(focused()).toBe(dialog('确认'))
    button('别处').focus()
    await view.rerender(page(false))
    expect(focused()).toBe(button('别处'))
  })

  it('goes to the nearest focusable ancestor when the control that opened it is gone', async () => {
    const page = (withButton: boolean, open: boolean) => h('div', { tabIndex: 0, 'data-card': 'c' },
      h('div', null, withButton && h('button', { type: 'button', 'aria-label': '打开' })),
      open && h(Dialog, { title: '确认', onClose: () => {}, actions: null }),
    )
    const view = await render(page(true, false))
    button('打开').focus()
    await view.rerender(page(true, true))
    expect(focused()).toBe(dialog('确认'))
    await view.rerender(page(false, false))
    expect(focused().getAttribute('data-card')).toBe('c')
  })

  describe('a dialog over a sheet', () => {
    const card = h('div', { tabIndex: 0, 'data-card': 'c' }, h('button', { type: 'button', 'aria-label': '打开' }))
    const sheetWith = (dialogOpen: boolean, dialogFirst: boolean) => {
      const confirm = dialogOpen && h(Dialog, { key: 'd', title: '确认', onClose: () => {}, actions: null })
      const sheet = h(Sheet, { key: 's', title: '模块', onClose: () => {}, children: h('button', { type: 'button', 'aria-label': '卸载' }) })
      return h('div', null, card, ...(dialogFirst ? [confirm, sheet] : [sheet, confirm]))
    }

    for (const dialogFirst of [false, true]) {
      it(`returns to the sheet, and to the card when both close together (dialog ${dialogFirst ? 'before' : 'after'} the sheet)`, async () => {
        const view = await render(h('div', null, card))
        button('打开').focus()
        await view.rerender(sheetWith(false, dialogFirst))
        expect(focused()).toBe(dialog('模块'))
        button('卸载').focus()
        await view.rerender(sheetWith(true, dialogFirst))
        expect(focused()).toBe(dialog('确认'))
        await view.rerender(sheetWith(false, dialogFirst))
        expect(focused()).toBe(button('卸载'))

        await view.rerender(sheetWith(true, dialogFirst))
        expect(focused()).toBe(dialog('确认'))
        await view.rerender(h('div', null, card))
        expect(dialogs()).toEqual([])
        expect(focused()).toBe(button('打开'))
      })
    }
  })
})

const VERSIONS = ['1.2.0', '1.1.0', '1.0.0'].map(version => ({ version, downloadUrl: `https://example.test/${version}.tgz` }))
const PICKED: MarketModule = {
  id: 'picked', name: 'Picked', category: 'tools', contracts: [], latestVersion: '1.2.0', installed: null,
  sources: [
    { sourceId: 'official', sourceName: '官方', builtin: true, latestVersion: '1.2.0', versions: VERSIONS },
    { sourceId: 'lab', sourceName: '实验室', builtin: false, latestVersion: '1.0.0', versions: VERSIONS.slice(2) },
  ],
}

describe('Escape with overlays inside overlays', () => {
  async function picker() {
    const closed = { count: 0 }
    await render(h(SourcePickerDialog, { module: PICKED, onClose: () => { closed.count += 1 }, onInstall: async () => {} }))
    return closed
  }

  it('closes the version menu of the source picker first, then the picker', async () => {
    const closed = await picker()
    expect(focused()).toBe(dialog('选择来源：Picked'))
    const versions = button('v1.2.0')
    await activate(versions)
    expect(menus()).toHaveLength(1)
    expect(focused().getAttribute('role')).toBe('menuitemradio')

    await pressFocused('Escape')
    expect(menus()).toEqual([])
    expect(closed.count).toBe(0)
    expect(focused()).toBe(versions)

    await pressFocused('Escape')
    expect(closed.count).toBe(1)
  })

  it('leaves an Escape that cancels an input method composition to the input', async () => {
    const closed = await picker()
    await activate(button('v1.2.0'))
    await pressComposing('Escape')
    expect(menus()).toHaveLength(1)
    await pressFocused('Escape')
    expect(menus()).toEqual([])
    await pressComposing('Escape')
    expect(closed.count).toBe(0)
    await pressFocused('Escape')
    expect(closed.count).toBe(1)
  })

  it('closes the dialog opened last, whatever the callbacks of earlier renders', async () => {
    const log: string[] = []
    const make = (name: string, round: number) => h(Dialog, { title: name, onClose: () => log.push(`${name}${round}`), actions: null })
    const first = await render(make('甲', 0))
    const second = await render(make('乙', 0))
    await pressFocused('Escape')
    expect(log).toEqual(['乙0'])
    await first.rerender(make('甲', 1))
    await second.rerender(make('乙', 1))
    await first.rerender(make('甲', 2))
    await pressFocused('Escape')
    expect(log).toEqual(['乙0', '乙1'])
    await second.rerender(h('div'))
    await pressFocused('Escape')
    expect(log).toEqual(['乙0', '乙1', '甲2'])
  })

  it('closes only a dialog over a sheet, then the sheet, one per key press', async () => {
    const log: string[] = []
    await render(h(Sheet, { title: '模块', onClose: () => log.push('sheet'), children: null }))
    const confirm = await render(h(Dialog, { title: '确认', onClose: () => log.push('dialog'), actions: null }))
    await pressFocused('Escape')
    expect(log).toEqual(['dialog'])
    await confirm.rerender(h('div'))
    await pressFocused('Escape')
    expect(log).toEqual(['dialog', 'sheet'])
  })
})
