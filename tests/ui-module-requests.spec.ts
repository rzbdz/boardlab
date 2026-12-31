import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, button, buttons, cleanup, click, dispatch, FakeElement, FakeEvent, fakeDocument, findAll, h, press, render, stubFetch, typeInto, waitFor } from './helpers/ui-dom.ts'
import type { ModuleRequest } from '../src/shared/types.ts'
import { ModuleRequestBanner } from '../src/ui/app/ModuleRequestBanner.tsx'
import { orderRequests, overflows, visibleRequests } from '../src/ui/app/moduleRequestOrder.ts'
import { moduleInfo } from './helpers/ui-boards.ts'
import { inShell } from './helpers/ui-shell.ts'

afterEach(cleanup)

const base: ModuleRequest = {
  id: 'r1',
  moduleId: 'human',
  prompt: 'Press the reset button',
  choices: ['done', 'cannot'],
  status: 'pending',
  answer: null,
  createdAt: '2026-12-30T00:00:00.000Z',
  expiresAt: '2026-12-30T00:05:00.000Z',
  answeredBy: null,
  cancelledBy: null,
  updatedAt: '2026-12-30T00:00:00.000Z',
  requester: null,
}

function pending(overrides: Partial<ModuleRequest> = {}): ModuleRequest {
  return { ...base, ...overrides }
}

/** A boardd with `requests`; records the JSON body of every request answer. */
function boardd(requests: ModuleRequest[]) {
  const answers: unknown[] = []
  const cancels: unknown[] = []
  stubFetch((url, init) => {
    const path = new URL(url, 'http://boardd.test').pathname
    if (path === '/api/modules/requests') return { requests }
    if (path === '/api/modules/requests/answer') {
      answers.push(JSON.parse(String(init.body)))
      return { ...requests[0], status: 'answered' }
    }
    if (path === '/api/modules/requests/cancel') {
      cancels.push(JSON.parse(String(init.body)))
      return { ...requests[0], status: 'cancelled' }
    }
    return {}
  })
  return { answers, cancels }
}

const answerInput = (): FakeElement => findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '回答')[0]!

describe('module request banner', () => {
  it('shows the module, prompt, choices and cancel action, and answers with a click', async () => {
    const { answers, cancels } = boardd([pending()])
    await render(inShell(h(ModuleRequestBanner)))
    await waitFor(() => expect(button('done')).toBeDefined())
    expect(fakeDocument.body.textContent).toContain('human')
    expect(fakeDocument.body.textContent).toContain('Press the reset button')
    expect(button('cannot')).toBeDefined()
    expect(button('取消请求')).toBeDefined()

    await click(button('done'))
    await waitFor(() => expect(answers).toEqual([{ id: 'r1', answer: 'done' }]))
    await click(button('取消请求'))
    await waitFor(() => expect(cancels).toEqual([{ id: 'r1' }]))
  })

  it('names the asking module by its name, with its id as the title, and falls back to the id', async () => {
    boardd([pending(), pending({ id: 'r2', moduleId: 'gone', prompt: 'From a module the page does not know', choices: [] })])
    const human = moduleInfo('human')
    human.manifest.name = '人工请求'
    await render(inShell(h(ModuleRequestBanner), { modules: [human] }))
    await waitFor(() => expect(button('done')).toBeDefined())
    const names = findAll(fakeDocument.body, element => element.getAttribute('class') === 'request-banner-meta' && element.hasAttribute('title'))
    expect(names.map(element => [element.textContent, element.getAttribute('title')])).toEqual([['人工请求', 'human'], ['gone', 'gone']])
  })

  it('answers free text with Enter only when not composing and not busy', async () => {
    const { answers } = boardd([pending({ choices: [] })])
    const { rerender } = await render(inShell(h(ModuleRequestBanner)))
    await waitFor(() => expect(findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '回答')).toHaveLength(1))
    await typeInto(answerInput(), 'ni')

    // Enter that picks an input-method candidate belongs to the input method.
    await act(async () => dispatch(answerInput(), new FakeEvent('keydown', true, { key: 'Enter', isComposing: true, keyCode: 229 })))
    expect(answers).toEqual([])

    // While an answer is being sent, Enter does not send another one.
    await rerender(inShell(h(ModuleRequestBanner), { busy: true }))
    expect(button('回答').hasAttribute('disabled')).toBe(true)
    await press(answerInput(), 'Enter')
    expect(answers).toEqual([])

    await rerender(inShell(h(ModuleRequestBanner)))
    await press(answerInput(), 'Enter')
    await waitFor(() => expect(answers).toEqual([{ id: 'r1', answer: 'ni' }]))
  })

  it('refuses a blank free-text answer and disables the answer button', async () => {
    const { answers } = boardd([pending({ choices: [] })])
    await render(inShell(h(ModuleRequestBanner)))
    await waitFor(() => expect(findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '回答')).toHaveLength(1))
    await typeInto(answerInput(), '   ')
    expect(button('回答').hasAttribute('disabled')).toBe(true)
    await press(answerInput(), 'Enter')
    expect(answers).toEqual([])
  })
})

/** A boardd whose list of pending requests the test changes between refreshes. */
function liveBoardd(initial: ModuleRequest[]) {
  const live = { requests: initial }
  stubFetch(url => new URL(url, 'http://boardd.test').pathname === '/api/modules/requests' ? { requests: live.requests } : {})
  return live
}

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 30, 0, minutes)).toISOString()
const ask = (id: string, expiresIn: number, overrides: Partial<ModuleRequest> = {}) =>
  pending({ id, prompt: `Question ${id}`, expiresAt: at(expiresIn), createdAt: at(0), choices: [], ...overrides })
const prompts = () => findAll(fakeDocument.body, element => (element.getAttribute('class') ?? '').startsWith('request-banner-prompt')).map(element => element.textContent)
const listOf = () => findAll(fakeDocument.body, element => (element.getAttribute('class') ?? '').startsWith('request-banners-list'))[0]!
const inputs = () => findAll(fakeDocument.body, element => element.getAttribute('aria-label') === '回答')

describe('module request banner list', () => {
  it('names the agent that asks through the module, with the full holder as the title', async () => {
    boardd([pending({ requester: 'agent:you:claude/s1' }), pending({ id: 'r2', requester: 'agent:lin:codex/abc', prompt: 'Other' })])
    const human = moduleInfo('human')
    human.manifest.name = '人工请求'
    await render(inShell(h(ModuleRequestBanner), { modules: [human] }))
    await waitFor(() => expect(prompts()).toHaveLength(2))
    const lines = findAll(fakeDocument.body, element => element.getAttribute('class') === 'request-banner-meta' && element.textContent.includes('提问'))
    expect(lines.map(element => element.textContent)).toEqual(['你的 claude 通过「人工请求」提问', 'lin 的 codex 通过「人工请求」提问'])
    const askers = findAll(fakeDocument.body, element => element.getAttribute('class') === 'request-banner-asker')
    expect(askers.map(element => element.getAttribute('title'))).toEqual(['agent:you:claude/s1', 'agent:lin:codex/abc'])
    const moduleName = findAll(lines[0]!, element => element.getAttribute('title') === 'human')
    expect(moduleName.map(element => element.textContent)).toEqual(['人工请求'])
  })

  it('shows the two requests that expire first and the rest behind a button that expands and collapses', async () => {
    liveBoardd([ask('late', 50), ask('soon', 5), ask('mid', 20), ask('later', 60), ask('next', 10)])
    await render(inShell(h(ModuleRequestBanner)))
    await waitFor(() => expect(prompts()).toEqual(['Question soon', 'Question next']))
    const more = button('还有 3 条待回答')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-controls')).toBe(listOf().getAttribute('id'))
    expect(listOf().getAttribute('class')).toBe('request-banners-list')

    await click(more)
    expect(prompts()).toEqual(['Question soon', 'Question next', 'Question mid', 'Question late', 'Question later'])
    expect(button('收起').getAttribute('aria-expanded')).toBe('true')
    expect(listOf().getAttribute('class')).toBe('request-banners-list is-expanded')

    await click(button('收起'))
    expect(prompts()).toEqual(['Question soon', 'Question next'])
    expect(button('还有 3 条待回答').getAttribute('aria-expanded')).toBe('false')
  })

  it('stays expanded when requests arrive and end', async () => {
    const live = liveBoardd([ask('a', 5), ask('b', 10), ask('c', 15)])
    const { rerender } = await render(inShell(h(ModuleRequestBanner), { refreshKey: 0 }))
    await waitFor(() => expect(button('还有 1 条待回答')).toBeDefined())
    await click(button('还有 1 条待回答'))
    live.requests = [ask('new', 1), ask('b', 10), ask('c', 15), ask('d', 20)]
    await rerender(inShell(h(ModuleRequestBanner), { refreshKey: 1 }))
    await waitFor(() => expect(prompts()).toEqual(['Question new', 'Question b', 'Question c', 'Question d']))
    expect(button('收起').getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps what a person types, and the request they type into, when others arrive or end', async () => {
    const live = liveBoardd([ask('a', 5), ask('b', 10), ask('c', 15)])
    const { rerender } = await render(inShell(h(ModuleRequestBanner), { refreshKey: 0 }))
    await waitFor(() => expect(inputs()).toHaveLength(2))
    const typing = inputs()[1]!
    typing.focus()
    await typeInto(typing, 'half an answer')

    // Two requests that expire sooner arrive: b is no longer among the first two, but stays shown with its text.
    live.requests = [ask('x', 1), ask('y', 2), ...live.requests]
    await rerender(inShell(h(ModuleRequestBanner), { refreshKey: 1 }))
    await waitFor(() => expect(prompts()).toEqual(['Question x', 'Question y', 'Question b']))
    expect(inputs()[2]).toBe(typing)
    expect((typing as unknown as { value: string }).value).toBe('half an answer')
    expect(fakeDocument.activeElement).toBe(typing)
    expect(button('还有 2 条待回答')).toBeDefined()

    // One of them ends: the typed answer and the focus are still there.
    live.requests = live.requests.filter(request => request.id !== 'x')
    await rerender(inShell(h(ModuleRequestBanner), { refreshKey: 2 }))
    await waitFor(() => expect(prompts()).toEqual(['Question y', 'Question a', 'Question b']))
    expect(inputs()[2]).toBe(typing)
    expect((typing as unknown as { value: string }).value).toBe('half an answer')
    expect(fakeDocument.activeElement).toBe(typing)

    // Expanding and collapsing does not lose it either; once the answer is cleared, b falls back behind the button.
    await click(button('还有 1 条待回答'))
    await click(button('收起'))
    expect((inputs()[2] as unknown as { value: string }).value).toBe('half an answer')
    await typeInto(inputs()[2]!, '')
    expect(prompts()).toEqual(['Question y', 'Question a'])
    await click(button('还有 2 条待回答'))
    expect((inputs()[2] as unknown as { value: string }).value).toBe('')
  })
})

describe('module request prompt', () => {
  // The fake page has no layout: a prompt element reports a height from its text, as a browser clamping it to four lines would.
  const LINE = 20
  beforeEach(() => {
    const prompt = (element: FakeElement) => (element.getAttribute('class') ?? '').startsWith('request-banner-prompt')
    Object.defineProperty(FakeElement.prototype, 'scrollHeight', {
      configurable: true, get(this: FakeElement) { return prompt(this) ? Math.ceil(this.textContent.length / 40) * LINE : 0 },
    })
    Object.defineProperty(FakeElement.prototype, 'clientHeight', {
      configurable: true, get(this: FakeElement) { return prompt(this) ? Math.min(Math.ceil(this.textContent.length / 40), 4) * LINE : 0 },
    })
  })
  afterEach(() => {
    delete (FakeElement.prototype as unknown as Record<string, unknown>).scrollHeight
    delete (FakeElement.prototype as unknown as Record<string, unknown>).clientHeight
  })

  it('offers 展开 only for a prompt that overflows its lines, and toggles it with aria-expanded', async () => {
    boardd([pending({ id: 'short', prompt: 'Press reset' }), pending({ id: 'long', prompt: 'Unplug the cable and wait. '.repeat(20), expiresAt: at(30) })])
    await render(inShell(h(ModuleRequestBanner)))
    await waitFor(() => expect(buttons('展开')).toHaveLength(1))
    const more = button('展开')
    const long = findAll(fakeDocument.body, element => element.getAttribute('id') === more.getAttribute('aria-controls'))[0]!
    expect(long.textContent).toContain('Unplug the cable')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(long.getAttribute('class')).toBe('request-banner-prompt')

    await click(more)
    expect(button('收起').getAttribute('aria-expanded')).toBe('true')
    expect(long.getAttribute('class')).toBe('request-banner-prompt is-open')
    await click(button('收起'))
    expect(button('展开').getAttribute('aria-expanded')).toBe('false')
    expect(long.getAttribute('class')).toBe('request-banner-prompt')
  })
})

describe('module request order', () => {
  it('orders by deadline, then creation and id, and keeps requests being worked on', () => {
    const list = orderRequests([ask('c', 10), ask('b', 10), ask('a', 5), ask('z', 10, { createdAt: at(-1) })])
    expect(list.map(request => request.id)).toEqual(['a', 'z', 'b', 'c'])
    expect(visibleRequests(list, false, new Set()).shown.map(request => request.id)).toEqual(['a', 'z'])
    expect(visibleRequests(list, false, new Set(['c'])).shown.map(request => request.id)).toEqual(['a', 'z', 'c'])
    expect(visibleRequests(list, false, new Set(['c'])).hidden).toBe(1)
    expect(visibleRequests(list, true, new Set())).toEqual({ shown: list, hidden: 0 })
    expect(overflows(null)).toBe(false)
    expect(overflows({ scrollHeight: 81, clientHeight: 80 })).toBe(false)
    expect(overflows({ scrollHeight: 120, clientHeight: 80 })).toBe(true)
  })
})
