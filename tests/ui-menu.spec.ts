import { afterEach, describe, expect, it } from 'vitest'
import { act, button, cleanup, click, dispatch, fakeDocument, FakeEvent, findAll, h, pressFocused, render, stubFetch, tabLabels, textOf, type FakeElement } from './helpers/ui-dom.ts'
import { Menu, menuItemAriaChecked, menuItemRole, type MenuItem } from '../src/ui/components/Menu.tsx'
import { Row } from '../src/ui/components/Panel.tsx'
import { Sheet } from '../src/ui/components/Sheet.tsx'
import { menuKeyTarget } from '../src/ui/components/keys.ts'
import { BoardsPage } from '../src/ui/features/boards/BoardsPage.tsx'
import { testBoard } from './helpers/ui-boards.ts'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(cleanup)

const focused = () => fakeDocument.activeElement
const menus = () => findAll(fakeDocument.body, element => element.getAttribute('role') === 'menu')
const focusedLabel = () => focused().getAttribute('role') === 'menuitem' ? textOf(focused()) : `<${focused().getAttribute('aria-label') ?? focused().nodeName}>`

interface Log { selected: Array<{ label: string, focus: FakeElement }>, cardKeys: string[], activated: number }

function itemsFor(log: Log, extra: MenuItem[] = []): MenuItem[] {
  const item = (label: string, disabled = false): MenuItem => ({ label, disabled, onSelect: () => log.selected.push({ label, focus: focused() }) })
  return [
    { kind: 'section', label: '分组' },
    item('停用一', true),
    item('甲'),
    { kind: 'separator' },
    item('乙'),
    item('丙'),
    item('停用二', true),
    ...extra,
  ]
}

/** A Menu whose trigger sits in a focusable card, as the ⋯ of a board card does, whose clicks stay with its controls. */
function card(log: Log, items: MenuItem[]) {
  return h(Row, {
    className: 'test-card',
    onActivate: () => { log.activated += 1 },
    onKeyDown: (event: { key: string }) => { log.cardKeys.push(event.key) },
    children: h('div', { onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
      h(Menu, {
        items,
        trigger: ({ toggle, ref }) => h('button', { ref, type: 'button', 'aria-label': '更多', onClick: toggle }),
      }),
      h('button', { type: 'button', 'aria-label': '下一个' }),
    ),
  })
}

async function openCard(extra: MenuItem[] = []) {
  const log: Log = { selected: [], cardKeys: [], activated: 0 }
  const view = await render(card(log, itemsFor(log, extra)))
  const trigger = button('更多')
  trigger.focus()
  await click(trigger)
  return { log, trigger, view }
}

describe('menu keys', () => {
  it('moves among enabled items only, wraps, and keeps the keys from the page and the card', async () => {
    const { log, trigger } = await openCard()
    expect(menus()).toHaveLength(1)
    expect(focusedLabel()).toBe('甲')
    const steps: Array<[string, string]> = [
      ['ArrowDown', '乙'], ['ArrowDown', '丙'], ['ArrowDown', '甲'], ['ArrowUp', '丙'], ['ArrowUp', '乙'],
      ['Home', '甲'], ['End', '丙'], ['ArrowUp', '乙'],
    ]
    for (const [key, label] of steps) {
      const event = await pressFocused(key)
      expect(focusedLabel(), key).toBe(label)
      expect(event.defaultPrevented, key).toBe(true)
    }
    expect(log.cardKeys).toEqual([])
    expect(log.activated).toBe(0)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('announces the menu on the trigger', async () => {
    const { trigger } = await openCard()
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(menus()[0]!.getAttribute('id'))
    await pressFocused('Escape')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.hasAttribute('aria-controls')).toBe(false)
  })

  it('closes on Escape and gives the focus back to the trigger', async () => {
    const { trigger } = await openCard()
    await pressFocused('ArrowDown')
    await pressFocused('Escape')
    expect(menus()).toEqual([])
    expect(focused()).toBe(trigger)
  })

  it('closes on Tab from the trigger, leaving the move to the next control to the browser', async () => {
    const { trigger, log } = await openCard()
    await pressFocused('ArrowDown')
    const event = await pressFocused('Tab')
    expect(menus()).toEqual([])
    expect(focused()).toBe(trigger)
    expect(event.defaultPrevented).toBe(false)
    expect(log.selected).toEqual([])
  })

  it('gives the focus back to the trigger before the chosen action runs', async () => {
    const { trigger, log } = await openCard()
    await pressFocused('ArrowDown')
    await click(focused())
    expect(log.selected).toEqual([{ label: '乙', focus: trigger }])
    expect(menus()).toEqual([])
    expect(focused()).toBe(trigger)
  })

  it('focuses the first enabled item again on every opening', async () => {
    const { trigger } = await openCard()
    await pressFocused('End')
    await pressFocused('Escape')
    await click(trigger)
    expect(focusedLabel()).toBe('甲')
  })

  it('keeps the focus where it is when the items are refreshed while open', async () => {
    const { log, view } = await openCard()
    await pressFocused('ArrowDown')
    expect(focusedLabel()).toBe('乙')
    await view.rerender(card(log, itemsFor(log)))
    expect(focusedLabel()).toBe('乙')
    await view.rerender(card(log, itemsFor(log, [{ label: '丁', onSelect: () => {} }])))
    expect(focusedLabel()).toBe('乙')
    await pressFocused('End')
    expect(focusedLabel()).toBe('丁')
  })

  it('leaves the focus on what a click outside chose', async () => {
    await openCard()
    const outside = button('下一个')
    await act(async () => dispatch(outside, new FakeEvent('mousedown', true, { button: 0 })))
    outside.focus()
    await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
    expect(menus()).toEqual([])
    expect(focused()).toBe(outside)
  })

  it('leaves the focus on the trigger when no item can be chosen', async () => {
    const log: Log = { selected: [], cardKeys: [], activated: 0 }
    await render(card(log, [{ label: '停用', disabled: true, onSelect: () => {} }]))
    const trigger = button('更多')
    trigger.focus()
    await click(trigger)
    expect(menus()).toHaveLength(1)
    expect(focused()).toBe(trigger)
  })

  it('pick the target of each key, skipping what cannot be chosen', () => {
    const usable = (index: number) => [false, true, false, true, true, false][index] ?? false
    expect(menuKeyTarget('Home', -1, 6, usable)).toBe(1)
    expect(menuKeyTarget('End', -1, 6, usable)).toBe(4)
    expect(menuKeyTarget('ArrowDown', 1, 6, usable)).toBe(3)
    expect(menuKeyTarget('ArrowDown', 4, 6, usable)).toBe(1)
    expect(menuKeyTarget('ArrowUp', 1, 6, usable)).toBe(4)
    expect(menuKeyTarget('ArrowDown', -1, 6, usable)).toBe(1)
    expect(menuKeyTarget('ArrowUp', -1, 6, usable)).toBe(4)
    expect(menuKeyTarget('Enter', 1, 6, usable)).toBeNull()
    expect(menuKeyTarget('Home', -1, 3, () => false)).toBeNull()
  })
})

describe('menu in a sheet', () => {
  it('closes only the menu on Escape, and the sheet on the next one', async () => {
    let closed = 0
    await render(h(Sheet, {
      title: 'b',
      menuItems: [{ label: '甲', onSelect: () => {} }],
      onClose: () => { closed += 1 },
      children: null,
    }))
    const trigger = button('更多操作')
    trigger.focus()
    await click(trigger)
    expect(focusedLabel()).toBe('甲')
    await pressFocused('Escape')
    expect(menus()).toEqual([])
    expect(closed).toBe(0)
    expect(focused()).toBe(trigger)
    await pressFocused('Escape')
    expect(closed).toBe(1)
  })
})

describe('board card menu by keyboard', () => {
  it('moves without opening the sheet, and 拿锁 opens its prompt with the focus in it', async () => {
    stubFetch(() => ({ lines: [] }))
    await render(inShell(h(BoardsPage), { state: testState({ boards: [testBoard()] }) }))
    const more = button('b 更多操作')
    more.focus()
    await click(more)
    expect(focusedLabel()).toBe('查看详情')
    for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Home', 'End']) await pressFocused(key)
    expect(focusedLabel()).toBe('拿锁')
    expect(tabLabels('b 视图')).toEqual([])
    await click(focused())
    expect(menus()).toEqual([])
    expect(tabLabels('b 视图')).toEqual([])
    const [dialog] = findAll(fakeDocument.body, element => element.getAttribute('role') === 'dialog')
    expect(dialog!.getAttribute('aria-label')).toBe('拿锁 b')
    expect(focused().nodeName).toBe('INPUT')
    expect(dialog!.contains(focused())).toBe(true)
  })
})

describe('menu item accessibility semantics', () => {
  it('uses menuitemradio and exposes checked state for checked items', () => {
    const item = { label: '深色', checked: true, onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitemradio')
    expect(menuItemAriaChecked(item)).toBe(true)
  })

  it('preserves an unchecked radio item state', () => {
    const item = { label: '浅色', checked: false, onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitemradio')
    expect(menuItemAriaChecked(item)).toBe(false)
  })

  it('keeps action items without a checked state as menuitem', () => {
    const item = { label: '退出', onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitem')
    expect(menuItemAriaChecked(item)).toBeUndefined()
  })
})
