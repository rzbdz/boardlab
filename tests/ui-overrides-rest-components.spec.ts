import { afterEach, describe, expect, it } from 'vitest'
import { act, button, cleanup, click, fakeDocument, FakeEventSource, findAll, h, pressFocused, render, textOf, typeInto, type FakeNode } from './helpers/ui-dom.ts'
import { setOverrides } from '../src/ui/frontend/overridable.tsx'
import {
  Console,
  Dialog,
  Disclosure,
  Menu,
  Sheet,
  Toasts,
  type ConsoleDieSwitcherProps,
  type ConsoleInputProps,
  type ConsoleOutputProps,
  type DialogHeaderProps,
  type DisclosureSummaryProps,
  type MenuItem,
  type MenuOptionProps,
  type MenuSectionLabelProps,
  type SheetHeaderProps,
  type ToastProps,
} from '../src/ui/frontend/sdk.ts'
import { chip } from './helpers/ui-boards.ts'

afterEach(async () => {
  await cleanup()
  setOverrides({})
})

const byClass = (name: string, root: FakeNode = fakeDocument.body) =>
  findAll(root, element => (element.getAttribute('class') ?? '').split(' ').includes(name))
const focused = () => fakeDocument.activeElement

describe('console parts', () => {
  it('streams into an overridden output, sends from an overridden input and switches dies from an overridden switcher', async () => {
    const sent: Array<[string | undefined, string]> = []
    function Output({ outputRef }: ConsoleOutputProps) {
      return h('pre', { ref: outputRef, className: 'my-out' })
    }
    function Input({ value, onChange, onSubmit, disabled, placeholder }: ConsoleInputProps) {
      return h('div', { className: 'my-input' },
        h('input', { value, disabled, placeholder, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }),
        h('button', { type: 'button', onClick: onSubmit }, '发送'))
    }
    function Switcher({ dies, activeDie, onSelect }: ConsoleDieSwitcherProps) {
      return h('div', { className: 'my-dies' }, dies.map(d =>
        h('button', { key: d.die, type: 'button', 'aria-pressed': d.die === activeDie, onClick: () => onSelect(d.die) }, `芯片 ${d.die}`)))
    }
    setOverrides({ ConsoleOutput: Output, ConsoleInput: Input, ConsoleDieSwitcher: Switcher })
    await render(h(Console, {
      boardName: 'b',
      dies: [chip('die0'), chip('die1')],
      canSend: true,
      onSend: async (die, text) => { sent.push([die, text]) },
      onError: () => {},
    }))

    expect(FakeEventSource.opened.map(source => source.url)).toEqual(['/api/console?board=b&die=die0'])
    await act(async () => {
      FakeEventSource.opened[0]!.emit('history', ['hello'])
      FakeEventSource.opened[0]!.emit('output', 'world')
    })
    expect(textOf(byClass('my-out')[0]!)).toBe('hello\nworld')
    expect(textOf(findAll(fakeDocument.body, element => element.getAttribute('data-testid') === 'console-status')[0]!)).toBe('实时串口')

    await typeInto(findAll(byClass('my-input')[0]!, element => element.nodeName === 'INPUT')[0]!, 'ls')
    await click(button('发送'))
    expect(sent).toEqual([['die0', 'ls']])

    await click(button('芯片 die1'))
    expect(FakeEventSource.opened.map(source => source.url)).toEqual(['/api/console?board=b&die=die0', '/api/console?board=b&die=die1'])
    expect(FakeEventSource.opened[0]!.closed).toBe(true)
  })
})

describe('menu parts', () => {
  it('keeps the focus, the arrow keys, choosing and Escape with overridden items', async () => {
    const chosen: string[] = []
    const items: MenuItem[] = [
      { kind: 'section', label: '分组' },
      { label: '甲', onSelect: () => chosen.push('甲') },
      { label: '乙', checked: true, onSelect: () => chosen.push('乙') },
    ]
    function Option({ item, itemRef, onChoose }: MenuOptionProps) {
      return h('button', { ref: itemRef, type: 'button', role: 'menuitem', className: 'my-item', disabled: item.disabled, onClick: onChoose },
        item.checked ? `● ${item.label}` : item.label)
    }
    function Heading({ label }: MenuSectionLabelProps) {
      return h('h4', { className: 'my-section' }, label)
    }
    setOverrides({ MenuOption: Option, MenuSectionLabel: Heading })
    await render(h(Menu, { items, trigger: ({ toggle, ref }) => h('button', { ref, type: 'button', 'aria-label': '更多', onClick: toggle }) }))
    const trigger = button('更多')
    trigger.focus()

    await click(trigger)
    expect(byClass('my-section').map(textOf)).toEqual(['分组'])
    expect(byClass('my-item').map(textOf)).toEqual(['甲', '● 乙'])
    expect(textOf(focused())).toBe('甲')
    await pressFocused('ArrowDown')
    expect(textOf(focused())).toBe('● 乙')
    await click(focused())
    expect(chosen).toEqual(['乙'])
    expect(byClass('my-item')).toHaveLength(0)
    expect(focused()).toBe(trigger)

    await click(trigger)
    await pressFocused('Escape')
    expect(byClass('my-item')).toHaveLength(0)
    expect(focused()).toBe(trigger)
  })
})

describe('overlay parts', () => {
  it('closes a dialog from an overridden header and still by Escape', async () => {
    let closed = 0
    function Header({ title, description, onClose }: DialogHeaderProps) {
      return h('header', { className: 'my-head' }, h('h3', null, `${title}：${description}`), h('button', { type: 'button', onClick: onClose }, '收起'))
    }
    setOverrides({ DialogHeader: Header })
    await render(h(Dialog, { title: '登记', description: '给板子起名', onClose: () => { closed += 1 }, actions: h('button', { type: 'button' }, '好') }))
    expect(textOf(byClass('my-head')[0]!)).toBe('登记：给板子起名收起')
    expect(findAll(fakeDocument.body, element => element.getAttribute('role') === 'dialog').map(element => element.getAttribute('aria-label'))).toEqual(['登记'])
    await click(button('收起'))
    await pressFocused('Escape')
    expect(closed).toBe(2)
  })

  it('gives an overridden sheet header the menu items and closes by it and by Escape', async () => {
    let closed = 0
    const picked: string[] = []
    function Header({ title, subtitle, menuItems, onClose }: SheetHeaderProps) {
      return h('header', { className: 'my-sheet-head' }, `${title} ${subtitle}`,
        (menuItems ?? []).flatMap(item => item.kind === undefined ? [h('button', { key: item.label, type: 'button', onClick: item.onSelect }, item.label)] : []),
        h('button', { type: 'button', onClick: onClose }, '收起'))
    }
    setOverrides({ SheetHeader: Header })
    await render(h(Sheet, {
      title: 'k3-a', subtitle: '槽位 1', menuItems: [{ label: '复位', onSelect: () => picked.push('复位') }],
      onClose: () => { closed += 1 }, children: h('p', { className: 'my-body' }, '内容'),
    }))
    expect(textOf(byClass('my-sheet-head')[0]!)).toBe('k3-a 槽位 1复位收起')
    expect(byClass('my-body').map(textOf)).toEqual(['内容'])
    await click(button('复位'))
    await click(button('收起'))
    await pressFocused('Escape')
    expect(picked).toEqual(['复位'])
    expect(closed).toBe(2)
  })

  it('shows overridden toasts inside the announced stack and an overridden disclosure summary inside its summary', async () => {
    function Note({ item }: ToastProps) {
      return h('p', { className: item.error ? 'my-toast bad' : 'my-toast' }, item.text)
    }
    function Summary({ summary, count }: DisclosureSummaryProps) {
      return h('b', { className: 'my-summary' }, `${summary}（${count}）`)
    }
    setOverrides({ Toast: Note, DisclosureSummary: Summary })
    await render(h('div', null,
      h(Toasts, { items: [{ id: 1, text: '已复位', error: false }, { id: 2, text: '复位失败', error: true }] }),
      h(Disclosure, { summary: '技术详情', count: 3, children: h('p', null, '细节') })))
    const stack = findAll(fakeDocument.body, element => element.getAttribute('role') === 'status')[0]!
    expect(byClass('my-toast', stack).map(element => [textOf(element), element.getAttribute('class')]))
      .toEqual([['已复位', 'my-toast'], ['复位失败', 'my-toast bad']])
    const summary = findAll(fakeDocument.body, element => element.nodeName === 'SUMMARY')[0]!
    expect(summary.parentNode?.nodeName).toBe('DETAILS')
    expect(byClass('my-summary', summary).map(textOf)).toEqual(['技术详情（3）'])
  })
})
