import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fakeDocument, FakeEventSource, findAll, h, openPageAt, render, stubFetch, waitFor } from './helpers/ui-dom.ts'
import type { ModuleInfo } from '../src/shared/types.ts'
import { api, appPath, identity, workbenchRoot } from '../src/ui/api.ts'
import { App } from '../src/ui/app/App.tsx'
import { testState } from './helpers/ui-shell.ts'

afterEach(cleanup)

describe('base-path request URLs', () => {
  it('keeps root API paths unchanged', () => {
    openPageAt('/')
    expect(workbenchRoot()).toBe('/')
    expect(appPath('/api/state')).toBe('/api/state')
  })

  it('finds the workbench root from a module page served below it', () => {
    openPageAt('/lab/api/modules/demo/ui/pages/index.html')
    expect(workbenchRoot()).toBe('/lab/')
    expect(appPath('/api/state')).toBe('/lab/api/state')
    openPageAt('/api/modules/demo/ui/index.html')
    expect(workbenchRoot()).toBe('/')
  })

  it('sends every api request below the base path with the identity header', async () => {
    openPageAt('/lab/')
    identity.set('alice')
    const calls = stubFetch(() => ({}))
    const file = new File(['image'], 'boot.img')
    const args: Record<string, unknown[]> = { flashUpload: ['b', 'boot', file], bootUpload: ['b', file] }
    const functions = Object.entries(api) as Array<[string, (...input: unknown[]) => Promise<unknown>]>
    for (const [name, call] of functions) await call(...(args[name] ?? ['b']))
    // One row per function, so a failure names the function that forgot the prefix or the header.
    expect(calls.map((call, index) => [functions[index]![0], call.url.startsWith('/lab/api/'), call.headers['X-Boards-User']]))
      .toEqual(functions.map(([name]) => [name, true, 'alice']))
  })

  it('opens the event stream and module tabs below the base path', async () => {
    openPageAt('/lab/')
    location.hash = '#demo'
    const demo: ModuleInfo = {
      enabled: true, running: true, dir: '', pid: null, status: 'active',
      manifest: {
        id: 'demo', name: 'Demo', version: '1.0.0', category: 'tools', entry: 'index.js', contracts: [],
        ui: { title: 'Demo', navTabs: [{ key: 'demo', label: '演示', entry: 'ui/pages/tab.html' }] },
      },
    }
    const calls = stubFetch(url => url.endsWith('/api/modules') ? { modules: [demo] } : testState())
    await render(h(App))
    await waitFor(() => expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toHaveLength(1))
    const [frame] = findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')
    expect(frame!.getAttribute('src')).toBe('/lab/api/modules/demo/ui/pages/tab.html?theme=light')
    expect(FakeEventSource.opened.map(source => source.url)).toEqual(['/lab/api/events'])
    expect(calls.map(call => call.url).sort()).toEqual(['/lab/api/modules', '/lab/api/modules/requests', '/lab/api/state'])
  })
})
