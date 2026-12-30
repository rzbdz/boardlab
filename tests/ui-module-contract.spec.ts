import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fakeDocument, findAll, h, loadFrame, openPageAt, render, stubFetch, waitFor, type FakeElement } from './helpers/ui-dom.ts'
import type { ModuleInfo } from '../src/shared/types.ts'
import { App } from '../src/ui/app/App.tsx'
import { ModuleTabPage } from '../src/ui/app/ModuleTabPage.tsx'
import { testState } from './helpers/ui-shell.ts'
import { moduleContext } from '../src/ui/app/moduleContext.ts'

afterEach(cleanup)

const page = (theme: 'light' | 'dark', user: string) => h(ModuleTabPage, {
  moduleId: 'example', entry: 'ui/index.html', label: 'Example', theme, user,
  onToast: () => {}, onRefresh: async () => {},
})

const frame = (): FakeElement => findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')[0]!
/** What the host posted to the frame since the last call. */
function received(): unknown[] {
  const posted = frame().contentWindow!.posted
  return posted.splice(0, posted.length)
}

describe('module tab context message', () => {
  for (const [opened, basePath] of [['/', ''], ['/lab/', '/lab'], ['/lab/api/modules/other/ui/', '/lab']] as const) {
    it(`sends theme, user and base path ${JSON.stringify(basePath)} to a page opened at ${opened}`, async () => {
      openPageAt(opened)
      const { rerender } = await render(page('light', 'user:troy'))
      expect(frame().getAttribute('src')).toBe(`${basePath}/api/modules/example/ui/index.html?theme=light`)
      received()

      await loadFrame(frame())
      expect(received()).toEqual([
        { type: 'boardlab:module-context', theme: 'light', user: 'user:troy', basePath },
        { type: 'boardlab:theme', theme: 'light' },
      ])

      await rerender(page('dark', 'user:troy'))
      expect(received()).toEqual([
        { type: 'boardlab:module-context', theme: 'dark', user: 'user:troy', basePath },
        { type: 'boardlab:theme', theme: 'dark' },
      ])

      await rerender(page('dark', 'user:sam'))
      expect(received()).toEqual([
        { type: 'boardlab:module-context', theme: 'dark', user: 'user:sam', basePath },
        { type: 'boardlab:theme', theme: 'dark' },
      ])

      await rerender(page('dark', 'user:sam'))
      expect(received()).toEqual([])
    })
  }

  it('passes the user boardd reports in its state to a module tab of the page', async () => {
    openPageAt('/lab/')
    location.hash = '#demo'
    const demo: ModuleInfo = {
      enabled: true, running: true, dir: '', pid: null, status: 'active',
      manifest: {
        id: 'demo', name: 'Demo', version: '1.0.0', category: 'tools', entry: 'index.js', contracts: [],
        ui: { title: 'Demo', navTabs: [{ key: 'demo', label: '演示', entry: 'ui/tab.html' }] },
      },
    }
    stubFetch(url => url.endsWith('/api/modules') ? { modules: [demo] } : testState({ you: 'user:troy' }))
    await render(h(App))
    await waitFor(() => expect(findAll(fakeDocument.body, element => element.nodeName === 'IFRAME')).toHaveLength(1))
    received()
    await loadFrame(frame())
    expect(received()).toEqual([
      { type: 'boardlab:module-context', theme: 'light', user: 'user:troy', basePath: '/lab' },
      { type: 'boardlab:theme', theme: 'light' },
    ])
  })
})

describe('module-host UI context', () => {
  it('exposes generic host context without lease credentials', () => {
    const context = moduleContext('dark', 'user:troy', '/boardlab-mainline')
    expect(context).toEqual({
      type: 'boardlab:module-context',
      theme: 'dark',
      user: 'user:troy',
      basePath: '/boardlab-mainline',
    })
    expect(context).not.toHaveProperty('token')
    expect(context).not.toHaveProperty('lease')
  })
})
