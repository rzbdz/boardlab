import { afterEach, describe, expect, it } from 'vitest'
import { button, buttons, cleanup, click, fakeDocument, FakeEventSource, findAll, flush, h, openPageAt, render, stubFetch, textOf, waitFor } from './helpers/ui-dom.ts'
import { App } from '../src/ui/app/App.tsx'
import { modulesFailureNotice, refreshErrorReason } from '../src/ui/app/refreshError.ts'
import type { ModuleInfo } from '../src/shared/types.ts'
import { moduleInfo, testBoard, YOU } from './helpers/ui-boards.ts'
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

describe('module list failure notices', () => {
  const failure = new Error('模块管理器没有响应')

  it('stand in for a list that was never read, and toast only when a read list goes stale', () => {
    expect(modulesFailureNotice(failure, { loaded: false, failing: false })).toEqual({ panel: '模块管理器没有响应', toast: null })
    expect(modulesFailureNotice(failure, { loaded: false, failing: true })).toEqual({ panel: '模块管理器没有响应', toast: null })
    expect(modulesFailureNotice(failure, { loaded: true, failing: false }))
      .toEqual({ panel: null, toast: '读取模块列表失败，显示的模块可能已过时：模块管理器没有响应' })
    expect(modulesFailureNotice(failure, { loaded: true, failing: true })).toEqual({ panel: null, toast: null })
  })
})

const VIEWER = moduleInfo('viewer', { view: '串口终端' })
const TAB_MODULE: ModuleInfo = {
  ...VIEWER,
  manifest: { ...VIEWER.manifest, ui: { ...VIEWER.manifest.ui!, navTabs: [{ key: 'bench', label: '工作台视图', entry: 'ui/index.html' }] } },
}
const MODULES_DOWN = '模块管理器没有响应'
const STALE_TOAST = `读取模块列表失败，显示的模块可能已过时：${MODULES_DOWN}`

/** A boardd whose state always answers and whose module list fails with a server error while `modulesDown` is set. */
function moduleBoardd() {
  const server = { modulesDown: false, calls: stubFetch(url => {
    const path = new URL(url, 'http://boardd.test').pathname
    if (path === '/api/state') return testState({ boards: [testBoard({ holder: YOU })] })
    if (path === '/api/modules') {
      if (!server.modulesDown) return { modules: [TAB_MODULE] }
      return new Response(JSON.stringify({ error: MODULES_DOWN }), { status: 500, headers: { 'content-type': 'application/json' } })
    }
    if (path === '/api/modules/sources') return { sources: [] }
    return { modules: [] }
  }) }
  return server
}

const moduleRequests = (calls: Array<{ url: string }>) => calls.filter(call => call.url.endsWith('/api/modules')).length
const frames = () => findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')
const moduleCards = () => findAll(fakeDocument.body, element => element.getAttribute('data-module-id') !== null).map(element => element.getAttribute('data-module-id'))

/** Sends a change event and waits until the shell has read the module list again. */
async function refreshVia(events: FakeEventSource, calls: Array<{ url: string }>) {
  const before = moduleRequests(calls)
  events.emit('changed', { board: null })
  await waitFor(() => expect(moduleRequests(calls)).toBeGreaterThan(before))
  await flush()
  await flush()
}

describe('the shell when only the module list fails', () => {
  it('keeps the last list, its tabs and console views, and toasts once per change to failing', async () => {
    openPageAt('/')
    const server = moduleBoardd()
    await render(h(App))
    await waitFor(() => expect(buttons('工作台视图')).toHaveLength(1))
    expect(buttons('串口终端')).toHaveLength(1)
    const [events] = FakeEventSource.opened
    await click(button('工作台视图'))
    expect(frames()).toHaveLength(1)

    server.modulesDown = true
    await refreshVia(events!, server.calls)
    expect(buttons('工作台视图')).toHaveLength(1)
    expect(frames()).toHaveLength(1)
    await waitFor(() => expect(toasts()).toEqual([STALE_TOAST]))
    await refreshVia(events!, server.calls)
    expect(toasts()).toEqual([STALE_TOAST])
    expect(buttons('工作台视图')).toHaveLength(1)
    expect(frames()).toHaveLength(1)
    expect(pageText()).not.toContain('与 boardd 的连接中断')

    await click(button('板子'))
    expect(buttons('串口终端')).toHaveLength(1)
    await click(button('模块'))
    await waitFor(() => expect(moduleCards()).toEqual(['viewer']))
    expect(pageText()).not.toContain('还没有已安装的模块')
    expect(pageText()).not.toContain('无法读取已安装的模块')

    server.modulesDown = false
    await refreshVia(events!, server.calls)
    expect(toasts()).toEqual([STALE_TOAST])
    server.modulesDown = true
    await refreshVia(events!, server.calls)
    await waitFor(() => expect(toasts()).toEqual([STALE_TOAST, STALE_TOAST]))
  })

  it('shows why a module list that was never read is missing, without a toast, and reads it on 重试', async () => {
    openPageAt('/')
    location.hash = '#modules'
    const server = moduleBoardd()
    server.modulesDown = true
    await render(h(App))
    await waitFor(() => expect(pageText()).toContain('无法读取已安装的模块'))
    expect(pageText()).toContain(MODULES_DOWN)
    expect(pageText()).not.toContain('还没有已安装的模块')
    expect(pageText()).not.toContain('0 个已启用')
    const [events] = FakeEventSource.opened
    await refreshVia(events!, server.calls)
    expect(pageText()).toContain('无法读取已安装的模块')
    expect(toasts()).toEqual([])
    expect(buttons('工作台视图')).toEqual([])

    server.modulesDown = false
    await click(button('重试'))
    await waitFor(() => expect(moduleCards()).toEqual(['viewer']))
    expect(pageText()).not.toContain('无法读取已安装的模块')
    expect(buttons('工作台视图')).toHaveLength(1)
    expect(toasts()).toEqual([])
  })
})
