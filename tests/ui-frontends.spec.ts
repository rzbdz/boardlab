import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fakeDocument, findAll, flush, h, openPageAt, render, stubFetch, textOf, waitFor, type FetchCall } from './helpers/ui-dom.ts'
import type { ModuleInfo } from '../src/shared/types.ts'
import { SettingsPage } from '../src/ui/features/settings/SettingsPage.tsx'
import { inShell } from './helpers/ui-shell.ts'

afterEach(cleanup)

const simpleUi = { id: 'simple-ui', name: 'SimpleUI', builtin: true }
const workbench = { id: 'example-workbench', name: 'Example workbench', builtin: false }

function mod(id: string, enabled: boolean, frontend: boolean, version = '1.0.0'): ModuleInfo {
  return {
    manifest: {
      id, name: id, version, category: 'frontend', entry: 'index.js', contracts: [],
      ...(frontend ? { ui: { title: id, frontend: { version: 1, entry: 'index.html' } } } : {}),
    },
    dir: `/modules/${id}`, enabled, running: enabled, pid: null, status: enabled ? 'active' : 'disabled',
  }
}

/** boardd's /api/frontends answering `list`, or failing when it is null. */
function frontends(list: Array<typeof simpleUi> | null) {
  const server: { list: Array<typeof simpleUi> | null, calls: FetchCall[] } = {
    list,
    calls: stubFetch((url): unknown => {
      if (!url.endsWith('/api/frontends')) return {}
      if (!server.list) return new Response(JSON.stringify({ error: '读取失败' }), { status: 500 })
      return { frontends: server.list }
    }),
  }
  return server
}

const section = () => textOf(fakeDocument.body).includes('工作台外观')
const rows = () => findAll(fakeDocument.body, element => element.getAttribute('data-frontend-id') !== null).map(row => {
  const [link] = findAll(row, element => element.nodeName === 'A')
  return { id: row.getAttribute('data-frontend-id'), text: textOf(row), href: link?.getAttribute('href') ?? null }
})
const frontendRequests = (calls: Array<{ url: string }>) => calls.filter(call => call.url.endsWith('/api/frontends')).length

describe('workbench frontends in settings', () => {
  it('hides the section when this page is the only frontend or the list cannot be read', async () => {
    for (const list of [[simpleUi], [], null]) {
      const server = frontends(list)
      await render(inShell(h(SettingsPage)))
      await waitFor(() => expect(frontendRequests(server.calls)).toBe(1))
      await flush()
      expect(section()).toBe(false)
      await cleanup()
    }
  })

  it('marks this page as the one in use and links the others below the base path', async () => {
    openPageAt('/lab/')
    frontends([simpleUi, workbench])
    await render(inShell(h(SettingsPage)))
    await waitFor(() => expect(section()).toBe(true))
    expect(rows()).toEqual([
      { id: 'simple-ui', text: 'SimpleUIBoardLab 自带正在使用', href: null },
      { id: 'example-workbench', text: 'Example workbench由模块提供切换', href: '/lab/?frontend=example-workbench' },
    ])
  })

  it('marks the version 2 frontend overriding this page as the one in use, and links back to the bundled one', async () => {
    frontends([simpleUi, workbench])
    await render(inShell(h(SettingsPage), { frontend: 'example-workbench' }))
    await waitFor(() => expect(section()).toBe(true))
    expect(rows()).toEqual([
      { id: 'simple-ui', text: 'SimpleUIBoardLab 自带切换', href: '/?frontend=simple-ui' },
      { id: 'example-workbench', text: 'Example workbench由模块提供正在使用', href: null },
    ])
  })

  it('offers a module frontend even when the bundled one is not listed', async () => {
    frontends([workbench])
    await render(inShell(h(SettingsPage)))
    await waitFor(() => expect(section()).toBe(true))
    expect(rows()).toEqual([{ id: 'example-workbench', text: 'Example workbench由模块提供切换', href: '/?frontend=example-workbench' }])
  })

  it('reads the list again only when a frontend module changes', async () => {
    const server = frontends([simpleUi])
    const page = (modules: ModuleInfo[]) => inShell(h(SettingsPage), { modules })
    const { rerender } = await render(page([mod('example-workbench', true, true), mod('serial', true, false)]))
    await waitFor(() => expect(frontendRequests(server.calls)).toBe(1))

    await rerender(page([mod('example-workbench', true, true), mod('serial', false, false)]))
    await flush()
    expect(frontendRequests(server.calls)).toBe(1)

    server.list = [simpleUi, workbench]
    for (const [count, modules] of [
      [2, [mod('example-workbench', false, true), mod('serial', true, false)]],
      [3, [mod('example-workbench', true, true)]],
      [4, [mod('example-workbench', true, true, '1.1.0')]],
      [5, [mod('serial', true, false)]],
    ] as const) {
      await rerender(page([...modules]))
      await waitFor(() => expect(frontendRequests(server.calls)).toBe(count))
    }
    await waitFor(() => expect(section()).toBe(true))
  })
})
