import { afterEach, describe, expect, it } from 'vitest'
import { act, button, cleanup, click, dispatch, FakeEvent, fakeDocument, findAll, h, press, render, stubFetch, typeInto, waitFor, type FakeElement } from './helpers/ui-dom.ts'
import type { ModuleRequest } from '../src/shared/types.ts'
import { ModuleRequestBanner } from '../src/ui/app/ModuleRequestBanner.tsx'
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
  cancelledBy: null, requester: null,
  updatedAt: '2026-12-30T00:00:00.000Z',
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
