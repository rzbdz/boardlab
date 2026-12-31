import { afterEach, describe, expect, it } from 'vitest'
import { button, cleanup, click, fakeDocument, h, openPageAt, render, textOf, waitFor } from './helpers/ui-dom.ts'
import type { ComponentType } from 'react'
import type { Proposal } from '../src/shared/types.ts'
import { App } from '../src/ui/app/App.tsx'
import { builtin, setOverrides } from '../src/ui/frontend/overridable.tsx'
import * as ui from '../src/ui/frontend/sdk.ts'
import { BoardsPage } from '../src/ui/frontend/sdk.ts'
import { BOARDS, boardd, byClass, card, fullBoardd, markup, page, state, tab } from './helpers/ui-boards-page.ts'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(async () => {
  await cleanup()
  setOverrides({})
})

/** Every part this change adds, each overridden by a wrapper that renders BoardLab's own with the same props. */
const PARTS = [
  'BoardCard', 'BoardCardActions', 'BoardConnections', 'BoardConsolePane', 'BoardEmptySlotRow', 'BoardFlashOutput', 'BoardFlashStatus',
  'BoardGroupHeading', 'BoardHostGroup', 'BoardLockActions', 'BoardLogLines', 'BoardLogMessage', 'BoardLogNotice', 'BoardLogSearch',
  'BoardLogToolbar', 'BoardMoreMenu', 'BoardOverview', 'BoardQueue', 'BoardSheetFrame', 'BoardStatusList', 'BoardsHeader', 'BoardsNoBoards',
  'BoardsNoSlots', 'BoardsTabs', 'ModuleRequestBanner', 'ModuleRequestItem', 'ModuleTabHeader', 'RequestAsker', 'RequestPrompt',
  'SidebarBrand', 'SidebarNavItem', 'TopBarStatus', 'TopBarThemeSwitch', 'TopBarUserMenu',
] as const

/** Overrides of every part in PARTS that render BoardLab's own, and the names rendered through them. */
function passThrough(): { overrides: Record<string, ComponentType<Record<string, unknown>>>, used: Set<string> } {
  const used = new Set<string>()
  const overrides = Object.fromEntries(PARTS.map(name => {
    const Own = builtin((ui as unknown as Record<string, ComponentType<Record<string, unknown>>>)[name]!)
    return [name, (props: Record<string, unknown>) => {
      used.add(name)
      return h(Own, props)
    }]
  }))
  return { overrides, used }
}

/** Walks the boards page, its sheet, menu and dialogs through their states and returns the markup of each. */
async function boardsPageStates(): Promise<string[]> {
  const server = boardd()
  const shots: string[] = []
  const shot = () => shots.push(markup(fakeDocument.body))
  const { rerender } = await page({ state: state({ proposals: [{ id: 'p1' } as unknown as Proposal] }) })
  shot()
  await click(button('a 更多操作'))
  shot()
  await click(button('a 更多操作'))
  await click(card('c'))
  shot()
  await click(tab('连接'))
  shot()
  await click(tab('日志'))
  await waitFor(() => expect(byClass('board-log-lines')).toHaveLength(1))
  shot()
  server.failLog = true
  await click(button('刷新'))
  await waitFor(() => expect(byClass('board-log-notice')).toHaveLength(1))
  shot()
  await click(button('关闭'))
  await click(card('b'))
  shot()
  await click(button('关闭'))
  await click(button('拿锁', card('a')))
  shot()
  await click(button('取消'))
  await rerender(inShell(h(BoardsPage), { state: state(), subRoute: 'empty' }))
  shot()
  await rerender(inShell(h(BoardsPage), { state: state({ boards: [BOARDS[4]!] }), subRoute: 'local' }))
  shot()
  await rerender(inShell(h(BoardsPage), { state: testState() }))
  shot()
  await rerender(inShell(h(ui.BoardFlashDialog, { board: BOARDS[1]!, onClose: () => {} }), { state: state() }))
  await waitFor(() => expect(textOf(fakeDocument.body)).toContain('未检测到 fastboot 设备'))
  shot()
  await cleanup()
  return shots
}

/** Walks the frame of the page: the request banner, the top bar and its user menu, the sidebar and a module tab. */
async function shellStates(): Promise<string[]> {
  openPageAt('/')
  fullBoardd()
  const shots: string[] = []
  const shot = () => shots.push(markup(fakeDocument.body))
  await render(h(App))
  await waitFor(() => expect(byClass('request-banner')).toHaveLength(1))
  shot()
  await click(button('用户菜单'))
  shot()
  await click(button('用户菜单'))
  await click(button('工具'))
  await waitFor(() => expect(byClass('module-tab-frame')).toHaveLength(1))
  shot()
  await cleanup()
  return shots
}

describe('the page without overrides', () => {
  it('is the same as with every new part overridden by BoardLab\'s own', async () => {
    const own = [...await boardsPageStates(), ...await shellStates()]
    const { overrides, used } = passThrough()
    setOverrides(overrides)
    const wrapped = [...await boardsPageStates(), ...await shellStates()]
    expect(new Set(own).size).toBe(own.length)
    expect(wrapped).toEqual(own)
    // Every part went through its override; 执行输出 needs a file chosen, which the fake cannot do.
    expect(PARTS.filter(name => !used.has(name))).toEqual(['BoardFlashOutput'])
  })
})
