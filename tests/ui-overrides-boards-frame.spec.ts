import { afterEach, describe, expect, it } from 'vitest'
import { act, button, cleanup, click, FakeEvent, fakeDocument, findAll, h, loadFrame, openPageAt, render, stubFetch, textOf, waitFor } from './helpers/ui-dom.ts'
import { App } from '../src/ui/app/App.tsx'
import { builtin, setOverrides } from '../src/ui/frontend/overridable.tsx'
import * as ui from '../src/ui/frontend/sdk.ts'
import type {
  ModuleRequestItemProps,
  ModuleTabHeaderProps,
  ModuleTabPageProps,
  RequestPromptProps,
  SidebarNavItemProps,
  TopBarStatusProps,
  TopBarThemeSwitchProps,
  TopBarUserMenuProps,
} from '../src/ui/frontend/sdk.ts'
import { YOU } from './helpers/ui-boards.ts'
import { byClass, fullBoardd, REQUEST } from './helpers/ui-boards-page.ts'
import { inShell } from './helpers/ui-shell.ts'

afterEach(async () => {
  await cleanup()
  setOverrides({})
})

describe('the parts of the frame', () => {
  it('gives the request parts their props, and answering and cancelling go to boardd', async () => {
    openPageAt('/')
    const sent = fullBoardd()
    const items: ModuleRequestItemProps[] = []
    setOverrides({
      ModuleRequestItem: (props: ModuleRequestItemProps) => {
        items.push(props)
        return h('div', { className: 'my-request' },
          h(builtin(ui.RequestAsker), { request: props.request, moduleName: props.moduleName, you: props.you }),
          h(ui.RequestPrompt, { text: props.request.prompt }),
          props.request.choices.map(choice => h('button', { key: choice, type: 'button', disabled: props.busy, onClick: () => props.onAnswer(choice) }, `答：${choice}`)),
          h('button', { type: 'button', onClick: props.onCancel }, '不答'))
      },
      RequestPrompt: (props: RequestPromptProps) => h('blockquote', { className: 'my-prompt' }, props.text),
    })
    await render(h(App))
    await waitFor(() => expect(byClass('my-request')).toHaveLength(1))

    expect(items.at(-1)).toMatchObject({ moduleName: '实验室工具', you: YOU, draft: '' })
    expect(byClass('my-prompt').map(textOf)).toEqual(['请按一下复位键'])
    expect(byClass('request-banner-asker').map(textOf)).toEqual(['alice'])
    await click(button('答：好了'))
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/modules/requests/answer', body: { id: 'q1', answer: '好了' } }]))
    await click(button('不答'))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'POST', path: '/api/modules/requests/cancel', body: { id: 'q1' } }))
  })

  it('runs a banner written with useModuleRequests, which shows two and expands to the rest', async () => {
    const requests = ['r1', 'r2', 'r3'].map((id, index) => ({ ...REQUEST, id, prompt: `问题 ${index + 1}`, requester: null, expiresAt: `2026-12-30T00:0${index + 1}:00.000Z` }))
    stubFetch(url => url.includes('/api/modules/requests') ? { requests } : {})
    function MyBanner() {
      const model = ui.useModuleRequests()
      return h('section', { className: 'my-banner' },
        model.shown.map(request => h('p', { key: request.id }, model.item(request).request.prompt)),
        model.hidden > 0 || model.expanded ? h('button', { type: 'button', 'aria-controls': model.listId, onClick: model.toggleExpanded }, model.expanded ? '少看' : `多看 ${model.hidden}`) : null)
    }
    setOverrides({ ModuleRequestBanner: MyBanner })
    await render(inShell(h(ui.ModuleRequestBanner)))
    await waitFor(() => expect(findAll(fakeDocument.body, element => element.nodeName === 'P').map(textOf)).toEqual(['问题 1', '问题 2']))
    await click(button('多看 1'))
    expect(findAll(fakeDocument.body, element => element.nodeName === 'P').map(textOf)).toEqual(['问题 1', '问题 2', '问题 3'])
    await click(button('少看'))
    expect(findAll(fakeDocument.body, element => element.nodeName === 'P')).toHaveLength(2)
  })

  it('gives the top bar, sidebar and module tab parts their props, and they act', async () => {
    openPageAt('/')
    fullBoardd()
    const themes: string[] = []
    setOverrides({
      TopBarUserMenu: (props: TopBarUserMenuProps) => h('button', { type: 'button', onClick: props.onOpenIdentity }, `我是 ${props.you}`),
      TopBarStatus: (props: TopBarStatusProps) => h('span', { className: 'my-status' }, props.connected ? '在线' : '离线'),
      TopBarThemeSwitch: (props: TopBarThemeSwitchProps) => h('button', { type: 'button', onClick: () => { themes.push(props.resolvedTheme); props.onThemePref('dark') } }, '换主题'),
      SidebarBrand: () => h('div', { className: 'my-brand' }, '我的实验室'),
      SidebarNavItem: (props: SidebarNavItemProps) => h('button', { type: 'button', className: props.active ? 'my-nav on' : 'my-nav', onClick: props.onSelect }, `去${props.item.label}`),
      ModuleTabHeader: (props: ModuleTabHeaderProps) => h('h1', { className: 'my-tab-title' }, `${props.label}·${props.subtitle ?? ''}`),
    })
    await render(h(App))
    await waitFor(() => expect(byClass('my-nav').map(textOf)).toEqual(['去板子', '去工具', '去模块', '去历史', '去设置']))

    expect(byClass('my-brand').map(textOf)).toEqual(['我的实验室'])
    expect(byClass('my-status').map(textOf)).toEqual(['在线'])
    expect(byClass('on').map(textOf)).toEqual(['去板子'])
    // The rest of the top bar and sidebar stay BoardLab's.
    expect(byClass('topbar')).toHaveLength(1)
    expect(findAll(fakeDocument.body, element => element.nodeName === 'ASIDE')).toHaveLength(1)

    await click(button('换主题'))
    expect(fakeDocument.documentElement.dataset.theme).toBe('dark')
    expect(themes).toEqual(['light'])

    await click(button('我是 user:you'))
    expect(byClass('modal-title').map(textOf)).toEqual(['换个名字'])
    await click(button('取消'))

    await click(button('去工具'))
    await waitFor(() => expect(byClass('my-tab-title').map(textOf)).toEqual(['工具·常用脚本']))
    expect(byClass('module-tab-frame')).toHaveLength(1)
    expect(location.hash).toBe('#tools')
  })

  it('runs a module tab written with useModuleTabFrame: context on load, toasts and refreshes from the view', async () => {
    stubFetch(() => ({}))
    const toasts: string[] = []
    let refreshes = 0
    function MyTab(props: ModuleTabPageProps) {
      const { ready, frame } = ui.useModuleTabFrame(props)
      return h('iframe', { ref: frame.ref, src: frame.src, onLoad: frame.onLoad, title: props.label, className: ready ? 'my-frame ready' : 'my-frame' })
    }
    setOverrides({ ModuleTabPage: MyTab })
    await render(h(ui.ModuleTabPage, {
      moduleId: 'lab-tools', entry: 'ui/index.html', label: '工具', theme: 'dark', user: YOU,
      onToast: text => { toasts.push(text) }, onRefresh: async () => { refreshes++ },
    }))
    const frame = byClass('my-frame')[0]!
    expect(frame.getAttribute('src')).toBe('/api/modules/lab-tools/ui/index.html?theme=dark')
    await loadFrame(frame)
    expect(frame.getAttribute('class')).toBe('my-frame ready')
    expect(frame.contentWindow!.posted).toContainEqual({ type: 'boardlab:module-context', theme: 'dark', user: YOU, basePath: '' })
    const view = window as unknown as { fire: (event: FakeEvent, capture: boolean) => void }
    await act(async () => {
      view.fire(new FakeEvent('message', false, { origin: window.location.origin, data: { type: 'boardlab:toast', text: '你好' } }), false)
      view.fire(new FakeEvent('message', false, { origin: window.location.origin, data: { type: 'boardlab:refresh' } }), false)
    })
    expect(toasts).toEqual(['你好'])
    expect(refreshes).toBe(1)
  })
})
