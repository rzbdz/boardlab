import { describe, expect, it } from 'vitest'
import type { ModuleInfo } from '../src/shared/types.ts'
import { boardConsoleTabs, resolveBoardConsole } from '../src/ui/features/boards/boardConsole.ts'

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
