import { describe, expect, it } from 'vitest'
import type { ModuleInfo } from '../src/shared/types.ts'
import { boardConsoleTabs, boardDetailStage, resolveBoardConsole } from '../src/ui/features/boards/boardConsole.ts'
import { boardArtwork, boardCardInitials, boardCardPalette, groupBoardsByHost } from '../src/ui/features/boards/boardState.ts'

function moduleInfo(id: string, options: { enabled?: boolean, view?: boolean, backend?: boolean } = {}): ModuleInfo {
  return {
    enabled: options.enabled ?? true,
    running: true,
    dir: '',
    pid: null,
    status: 'active',
    manifest: {
      id, name: id, version: '1.0.0', category: 'console', entry: 'index.js', contracts: [],
      capabilities: options.backend ? ['console-backend'] : [],
      ui: { title: id, consoleView: options.view ? { entry: 'index.html' } : undefined },
    },
  }
}

describe('board console tabs', () => {
  it('maps board detail tabs to stable desktop workbench stages', () => {
    expect(boardDetailStage('overview')).toBe('overview')
    expect(boardDetailStage('console')).toBe('console')
    expect(boardDetailStage('console:serial')).toBe('console')
    expect(boardDetailStage('logs')).toBe('logs')
    expect(boardDetailStage('conn')).toBe('connection')
  })

  it('creates stable Modern card initials and falls back for non-Latin names', () => {
    const board = { name: 'USBTEST-Master-k1-s1' } as never
    expect(boardCardInitials(board, '7')).toBe('US')
    expect(boardCardInitials({ name: '板子一号' } as never, '7')).toBe('7')
  })

  it('maps public product identity to independent artwork and protects against SoC collisions', () => {
    expect(boardArtwork('k1-x MUSE-Card', 'k1').key).toBe('compute')
    expect(boardArtwork('k3 COM260-GPIO', 'k3').key).toBe('carrier')
    expect(boardArtwork('k1 EVB', 'k1').key).toBe('generic')
    expect(boardArtwork('unknown product', 'k3').key).toBe('generic')
    expect(boardArtwork(null).icon).toBe('assets/board-generic.svg')
  })

  it('assigns stable colourful identity palettes and groups cards by host', () => {
    const boards = [
      { name: 'slot-2', slot: 2, remote: null, lab: null },
      { name: 'slot-1', slot: 1, remote: null, lab: null },
      { name: 'remote', slot: null, remote: { peerLabel: 'USBTEST-MASTER', remoteSlot: 1 }, lab: null },
    ] as never
    expect(boardCardPalette(boards[0])).toMatch(/^palette-[1-6]$/)
    expect(boardCardPalette(boards[0])).toBe(boardCardPalette(boards[0]))
    expect(groupBoardsByHost(boards).map(group => [group.label, group.boards.map(board => board.name)])).toEqual([
      ['USBTEST-MASTER', ['remote']],
      ['本机工作台', ['slot-1', 'slot-2']],
    ])
  })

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
