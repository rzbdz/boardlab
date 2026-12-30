import { describe, expect, it } from 'vitest'
import type { Board, ModuleInfo } from '../src/shared/types.ts'
import type { MenuItem } from '../src/ui/components/index.ts'
import {
  boardActivationTab,
  boardConsoleAction,
  boardConsoleTabs,
  resolveBoardConsole,
  resolveBoardSheetTab,
} from '../src/ui/features/boards/boardConsole.ts'
import { boardCardAction, buildBoardMenu } from '../src/ui/features/boards/boardMenu.ts'
import { getBoardRowMeta } from '../src/ui/features/boards/boardState.ts'
import { chip, moduleInfo, testBoard, YOU } from './helpers/ui-boards.ts'

describe('board console tabs', () => {
  it('offers the built-in live console for readable serial without an enabled console view', () => {
    const tabs = boardConsoleTabs([moduleInfo('backend', { backend: true }), moduleInfo('disabled', { enabled: false, view: true })], true)
    expect(tabs).toEqual([{ key: 'console', label: '控制台' }])
    expect(resolveBoardConsole(tabs, 'console:removed')?.key).toBe('console')
    expect(resolveBoardConsole(tabs, 'logs')).toBeUndefined()
  })

  it('prefers enabled module views and opens the console backend by default', () => {
    const tabs = boardConsoleTabs([moduleInfo('viewer', { view: true }), moduleInfo('backend', { view: true, backend: true })], true)
    expect(tabs.map(tab => tab.key)).toEqual(['console:backend', 'console:viewer'])
    expect(resolveBoardConsole(tabs, 'console')?.view).toEqual({ moduleId: 'backend', entry: 'index.html' })
    expect(resolveBoardConsole(tabs, 'console:viewer')?.view?.moduleId).toBe('viewer')
  })

  it('does not expose a console when serial cannot be read', () => {
    const tabs = boardConsoleTabs([moduleInfo('viewer', { view: true })], false)
    expect(tabs).toEqual([])
    expect(resolveBoardConsole(tabs, 'console:viewer')).toBeUndefined()
  })
})

const NO_MODULES: ModuleInfo[] = []
const BACKEND = [moduleInfo('backend', { backend: true })]
const VIEW = [moduleInfo('viewer', { view: '串口终端' })]
const DISABLED = [moduleInfo('backend', { backend: true, enabled: false }), moduleInfo('viewer', { view: true, enabled: false })]
const OTHER = [moduleInfo('power')]

const boards = {
  localOnline: testBoard(),
  localOffline: testBoard({ chips: [chip('die0', false)] }),
  remoteReadable: testBoard({ remote: {} }),
  remoteNoPermission: testBoard({ remote: { permissions: { consoleRead: false, control: true, ramBoot: true, flash: true, steal: false } } }),
  remoteDisconnected: testBoard({ remote: { connected: false } }),
}

function action(board: Board, modules: ModuleInfo[]) {
  return boardConsoleAction(board, getBoardRowMeta(board, [], YOU).canConsole, modules)
}

describe('board console action', () => {
  it('opens a readable console with or without a console module', () => {
    for (const modules of [NO_MODULES, BACKEND, DISABLED, OTHER]) {
      expect(action(boards.localOnline, modules)).toEqual({ label: '控制台', disabledReason: null })
      expect(action(boards.remoteReadable, modules)).toEqual({ label: '控制台', disabledReason: null })
    }
    expect(action(boards.remoteReadable, VIEW)).toEqual({ label: '串口终端', disabledReason: null })
  })

  it('offers no console action for an unreadable console without an enabled console module', () => {
    for (const modules of [NO_MODULES, DISABLED, OTHER]) {
      expect(action(boards.localOffline, modules)).toBeNull()
      expect(action(boards.remoteNoPermission, modules)).toBeNull()
      expect(action(boards.remoteDisconnected, modules)).toBeNull()
    }
  })

  it('explains an unreadable console when a console module is enabled', () => {
    for (const modules of [BACKEND, VIEW]) {
      expect(action(boards.localOffline, modules)?.disabledReason).toBe('没有在线的串口')
      expect(action(boards.remoteDisconnected, modules)?.disabledReason).toBe('没有在线的串口')
      expect(action(boards.remoteNoPermission, modules)?.disabledReason).toBe('该 Token 未授予串口权限')
    }
    expect(action(boards.localOffline, VIEW)?.label).toBe('串口终端')
  })

  it('opens the console from the card only for a board you hold whose console can be opened', () => {
    expect(boardActivationTab(true, { label: '控制台', disabledReason: null })).toBe('console')
    expect(boardActivationTab(true, { label: '控制台', disabledReason: '没有在线的串口' })).toBe('overview')
    expect(boardActivationTab(true, null)).toBe('overview')
    expect(boardActivationTab(false, { label: '控制台', disabledReason: null })).toBe('overview')
  })
})

function cardAndMenu(board: Board, modules: ModuleInfo[]) {
  const meta = getBoardRowMeta(board, [], YOU)
  const consoleAction = boardConsoleAction(board, meta.canConsole, modules)
  const menu = buildBoardMenu({
    board, slots: [], you: YOU, busy: false,
    run: async () => true, confirm: () => {}, onPrompt: () => {}, onOpenSheet: () => {},
    consoleAction,
  })
  const items = menu.filter((item): item is Extract<MenuItem, { label: string, onSelect: () => void }> => item.kind === undefined || item.kind === 'item')
  return { card: boardCardAction(board, meta, consoleAction), items: items.map(item => ({ label: item.label, disabled: !!item.disabled, title: item.title })) }
}

describe('board card and menu', () => {
  it('keeps 放锁 on the card of a board you hold when nothing can explain a closed console', () => {
    const { card, items } = cardAndMenu(testBoard({ holder: YOU, chips: [chip('die0', false)] }), NO_MODULES)
    expect(card).toBe('unlock')
    expect(items.map(item => item.label)).not.toContain('打开控制台')
    expect(items.map(item => item.label)).not.toContain('放锁')
  })

  it('moves 放锁 into the menu when the card opens the console', () => {
    const { card, items } = cardAndMenu(testBoard({ holder: YOU }), NO_MODULES)
    expect(card).toBe('console')
    expect(items).toContainEqual({ label: '打开控制台', disabled: false, title: undefined })
    expect(items.map(item => item.label)).toContain('放锁')
  })

  it('shows a disabled console with its reason when a console module is enabled', () => {
    const { card, items } = cardAndMenu(testBoard({ holder: YOU, chips: [chip('die0', false)] }), BACKEND)
    expect(card).toBe('console')
    expect(items).toContainEqual({ label: '打开控制台', disabled: true, title: '没有在线的串口' })
    expect(items.map(item => item.label)).toContain('放锁')
  })

  it('names the waiter when 放锁 moves into the menu', () => {
    const { items } = cardAndMenu(testBoard({ holder: YOU, waiters: ['user:alice'] }), NO_MODULES)
    expect(items.map(item => item.label)).toContain('放锁给 alice')
  })

  it('keeps the lock actions of boards you do not hold', () => {
    const free = cardAndMenu(testBoard(), BACKEND)
    expect(free.card).toBe('lock')
    expect(free.items.map(item => item.label)).toEqual(['查看详情', '打开控制台', '拿锁'])

    const taken = cardAndMenu(testBoard({ holder: 'user:alice' }), NO_MODULES)
    expect(taken.card).toBe('queue')
    expect(taken.items.map(item => item.label)).toEqual(['查看详情', '打开控制台', '排队', '抢锁'])

    const queued = cardAndMenu(testBoard({ holder: 'user:alice', waiters: [YOU], chips: [chip('die0', false)] }), NO_MODULES)
    expect(queued.card).toBe('unqueue')
    expect(queued.items.map(item => item.label)).toEqual(['查看详情', '退出排队', '抢锁'])
  })

  it('offers a readable remote console without a local console module, and none without permission', () => {
    const readable = cardAndMenu(testBoard({ holder: YOU, remote: {} }), NO_MODULES)
    expect(readable.card).toBe('console')
    const denied = cardAndMenu(testBoard({ holder: YOU, remote: { permissions: { consoleRead: false, control: true, ramBoot: true, flash: true, steal: false } } }), NO_MODULES)
    expect(denied.card).toBe('unlock')
    expect(denied.items.map(item => item.label)).not.toContain('打开控制台')
  })
})

describe('board sheet tab', () => {
  const tabs = boardConsoleTabs([], true)

  it('falls back to 概览 for a console or 日志 tab that cannot be shown', () => {
    expect(resolveBoardSheetTab('console', [], true)).toBe('overview')
    expect(resolveBoardSheetTab('logs', tabs, false)).toBe('overview')
    expect(resolveBoardSheetTab('logs', tabs, true)).toBe('logs')
    expect(resolveBoardSheetTab('conn', [], false)).toBe('conn')
    expect(resolveBoardSheetTab('console:gone', tabs, true)).toBe('console')
  })
})
