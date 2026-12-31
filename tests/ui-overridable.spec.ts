import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { cleanup, click, fakeDocument, FakeElement, findAll, h, render, textOf, type FakeNode } from './helpers/ui-dom.ts'
import { createRef, forwardRef, useState, type ReactNode } from 'react'
import { Button } from '../src/ui/components/Button.tsx'
import { Panel, Row } from '../src/ui/components/Panel.tsx'
import { StatusDot } from '../src/ui/components/Primitives.tsx'
import { Segmented } from '../src/ui/components/Segmented.tsx'
import { builtin, overridable, overridableNames, setOverrides } from '../src/ui/frontend/overridable.tsx'

afterEach(async () => {
  await cleanup()
  setOverrides({})
  vi.restoreAllMocks()
})

/** The DOM below `node` as markup, to compare two renders. */
function markup(node: FakeNode): string {
  if (!(node instanceof FakeElement)) return node.textContent
  const attributes = [...node.attributes].map(([name, value]) => ` ${name}="${value}"`).join('')
  return `<${node.nodeName}${attributes}>${node.childNodes.map(markup).join('')}</${node.nodeName}>`
}

const elements = (tag: string) => findAll(fakeDocument.body, element => element.nodeName === tag)

describe('overridable', () => {
  it('keeps the type of plain, generic and forwardRef components', () => {
    function Plain(props: { label: string }) { return h('span', null, props.label) }
    function Generic<T extends string>(props: { value: T, onChange: (next: T) => void }) { return h('span', null, props.value) }
    const Ref = forwardRef<HTMLButtonElement, { label: string }>(function Ref(props, ref) { return h('button', { ref }, props.label) })
    expectTypeOf(overridable('TypePlain', Plain)).toEqualTypeOf(Plain)
    expectTypeOf(overridable('TypeGeneric', Generic)).toEqualTypeOf(Generic)
    expectTypeOf(overridable('TypeRef', Ref)).toEqualTypeOf(Ref)
    expectTypeOf(Segmented<'a' | 'b'>).parameter(0).toHaveProperty('value').toEqualTypeOf<'a' | 'b'>()
  })

  it('refuses a name registered twice', () => {
    overridable('TwiceRegistered', () => null)
    expect(() => overridable('TwiceRegistered', () => null)).toThrow(/TwiceRegistered/)
    expect(overridableNames().filter(name => name === 'TwiceRegistered')).toHaveLength(1)
  })

  it('adds nothing to the DOM without overrides', async () => {
    const tree = (P: typeof Panel, R: typeof Row, B: typeof Button, D: typeof StatusDot) =>
      h(P, { padded: true, className: 'x', children: h(R, { interactive: true, onActivate: () => {}, children: [h(D, { key: 'd', tone: 'free', label: '空闲' }), h(B, { key: 'b', variant: 'primary', children: '拿锁' })] }) })
    const wrapped = await render(tree(Panel, Row, Button, StatusDot))
    const own = await render(tree(builtin(Panel), builtin(Row), builtin(Button), builtin(StatusDot)))
    expect(markup(wrapped.container)).toBe(markup(own.container))
    expect(markup(wrapped.container)).toContain('拿锁')
  })

  it('renders the override with the same props wherever the component is used', async () => {
    setOverrides({ StatusDot: ({ label }: { label?: ReactNode }) => h('b', { className: 'mine' }, label) })
    await render(h(Panel, { children: [h(StatusDot, { key: 1, tone: 'free', label: '空闲' }), h(StatusDot, { key: 2, tone: 'other', label: '占用' })] }))
    expect(elements('B').map(textOf)).toEqual(['空闲', '占用'])
  })

  it('forwards a ref to the built-in component and to an override that takes one', async () => {
    const ref = createRef<HTMLButtonElement>()
    await render(h(Button, { ref, children: '默认' }))
    expect((ref.current as unknown as FakeElement).nodeName).toBe('BUTTON')
    await cleanup()

    const Own = forwardRef<HTMLButtonElement, { children: ReactNode }>(function Own(props, own) {
      return h('button', { ref: own, className: 'own' }, props.children)
    })
    setOverrides({ Button: Own })
    const overridden = createRef<HTMLButtonElement>()
    await render(h(Button, { ref: overridden, children: '覆盖' }))
    expect((overridden.current as unknown as FakeElement).getAttribute('class')).toBe('own')
  })

  it('overrides a generic component and keeps its callbacks working', async () => {
    const picked: string[] = []
    setOverrides({
      Segmented: ({ options, onChange }: { options: Array<{ key: string, label: ReactNode }>, onChange: (key: string) => void }) =>
        h('div', null, options.map(option => h('a', { key: option.key, onClick: () => onChange(option.key) }, option.label))),
    })
    await render(h(Segmented<'a' | 'b'>, { label: '选项', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], value: 'a', onChange: key => { picked.push(key) } }))
    expect(elements('A').map(textOf)).toEqual(['A', 'B'])
    await click(elements('A')[1]!)
    expect(picked).toEqual(['b'])
  })

  it('lets an override wrap the built-in component, which keeps its own state', async () => {
    const Own = builtin(StatusDot)
    setOverrides({
      StatusDot: (props: Parameters<typeof Own>[0]) => {
        const [count] = useState(2)
        return h('span', { className: 'wrap', 'data-count': count }, h(Own, props))
      },
    })
    await render(h(StatusDot, { tone: 'mine', label: '你的' }))
    const [wrap] = findAll(fakeDocument.body, element => element.getAttribute('class') === 'wrap')
    expect(wrap!.getAttribute('data-count')).toBe('2')
    expect(findAll(wrap!, element => (element.getAttribute('class') ?? '').includes('status-dot mine'))).toHaveLength(1)
    expect(builtin(Panel)).not.toBe(Panel)
    expect(builtin(Own)).toBe(Own)
  })

  it('renders the built-in component in place of an override that throws, and reports each name once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    setOverrides({ StatusDot: () => { throw new Error('override broke') } })
    await render(h(Panel, { children: [h(StatusDot, { key: 1, tone: 'free', label: '一' }), h(StatusDot, { key: 2, tone: 'free', label: '二' })] }))
    expect(textOf(fakeDocument.body)).toBe('一二')
    expect(findAll(fakeDocument.body, element => element.getAttribute('class') === 'status-dot free')).toHaveLength(2)
    const ours = error.mock.calls.filter(call => String(call[0]).includes('override of StatusDot'))
    expect(ours).toHaveLength(1)
    expect((ours[0]![1] as Error).message).toBe('override broke')
  })

  it('leaves out names the page does not have and values that are not components', async () => {
    const result = setOverrides({ NoSuchComponent: () => null, Panel: 'not a component', StatusDot: () => h('i', null, 'x') })
    expect(result).toEqual({ unknown: ['NoSuchComponent'], invalid: ['Panel'] })
    await render(h(Panel, { className: 'kept', children: h(StatusDot, { tone: 'free' }) }))
    expect(findAll(fakeDocument.body, element => (element.getAttribute('class') ?? '').includes('kept'))).toHaveLength(1)
    expect(elements('I')).toHaveLength(1)
  })
})
