import { afterEach, describe, expect, it } from 'vitest'
import { button, buttons, cleanup, click, fakeDocument, FakeEventSource, findAll, flush, h, openPageAt, render, stubFetch, textOf, waitFor } from './helpers/ui-dom.ts'
import { App } from '../src/ui/app/App.tsx'
import { refreshErrorReason } from '../src/ui/app/refreshError.ts'
import { testState } from './helpers/ui-shell.ts'

// fetch rejects with a TypeError ("Failed to fetch" in Chromium) when boardd cannot be reached.
const unreachable = () => new TypeError('Failed to fetch')

afterEach(cleanup)

describe('refresh failure reasons', () => {
  it('explains an unreachable boardd in Chinese instead of the browser text', () => {
    const reason = refreshErrorReason(unreachable())
    expect(reason).not.toContain('Failed to fetch')
    expect(reason).toContain('连不上 boardd')
  })

  it('keeps the server message for other failures and has a fallback', () => {
    expect(refreshErrorReason(new Error('HTTP 503 服务不可用'))).toBe('HTTP 503 服务不可用')
    expect(refreshErrorReason(null)).toBe('原因不明，请确认 boardd 正在运行。')
  })
})

/** A boardd that answers the shell's two refresh requests, or cannot be reached while `down` is set. */
function boardd() {
  const server = { down: false, calls: stubFetch(url => {
    if (server.down) throw unreachable()
    return url.endsWith('/api/modules') ? { modules: [] } : testState()
  }) }
  return server
}

const pageText = () => textOf(fakeDocument.body)
const toasts = () => findAll(fakeDocument.body, element => (element.getAttribute('class') ?? '').split(' ').includes('toast')).map(textOf)
const stateRequests = (calls: Array<{ url: string }>) => calls.filter(call => call.url.endsWith('/api/state')).length

describe('the shell when a refresh fails', () => {
  it('shows why a page that never loaded failed, and loads it on 重试', async () => {
    openPageAt('/')
    const server = boardd()
    server.down = true
    await render(h(App))

    await waitFor(() => expect(pageText()).toContain('工作台暂时不可用'))
    expect(pageText()).toContain(refreshErrorReason(unreachable()))
    expect(toasts()).toEqual([])

    server.down = false
    await waitFor(() => expect(buttons('重试')).toHaveLength(1))
    const before = stateRequests(server.calls)
    await click(button('重试'))
    await waitFor(() => expect(pageText()).toContain('还没有槽位和板子'))
    expect(stateRequests(server.calls)).toBeGreaterThan(before)
    expect(pageText()).not.toContain('工作台暂时不可用')
  })

  it('keeps a loaded page, shows the banner and toasts once when refreshes start failing', async () => {
    openPageAt('/')
    const server = boardd()
    await render(h(App))
    await waitFor(() => expect(pageText()).toContain('还没有槽位和板子'))
    const [events] = FakeEventSource.opened

    server.down = true
    events!.emit('changed', { board: null })
    await waitFor(() => expect(toasts()).toEqual([`刷新失败，页面上的数据可能已过时：${refreshErrorReason(unreachable())}`]))
    expect(pageText()).toContain('与 boardd 的连接中断，正在重试…')
    expect(pageText()).toContain('还没有槽位和板子')
    expect(pageText()).not.toContain('工作台暂时不可用')

    const failed = stateRequests(server.calls)
    events!.emit('changed', { board: null })
    await waitFor(() => expect(stateRequests(server.calls)).toBeGreaterThan(failed))
    await flush()
    expect(toasts()).toHaveLength(1)

    server.down = false
    events!.emit('changed', { board: null })
    await waitFor(() => expect(pageText()).not.toContain('与 boardd 的连接中断'))
  })
})
