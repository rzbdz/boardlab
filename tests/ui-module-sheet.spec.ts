import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fakeDocument, findAll, h, render, stubFetch, textOf } from './helpers/ui-dom.ts'
import type { ModuleInfo } from '../src/shared/types.ts'
import { ModuleSheet } from '../src/ui/features/modules/ModuleSheet.tsx'
import { inShell } from './helpers/ui-shell.ts'

afterEach(cleanup)

const REASON = '模块 gone 的进程意外退出（退出码 1）。'
const NEXT = '下次调用这个模块时，boardd 会再次启动它；订阅了事件的模块由 boardd 自动重启。'

function gone(overrides: Partial<ModuleInfo>): ModuleInfo {
  return {
    manifest: { id: 'gone', name: 'Gone', version: '1.0.0', category: 'tools', entry: 'node missing.mjs', contracts: [] },
    dir: '/modules/gone', enabled: true, running: false, pid: null, status: 'starting',
    ...overrides,
  }
}

const sheet = (module: ModuleInfo) => inShell(h(ModuleSheet, { module, updateOffer: null, onClose: () => {}, onReload: async () => {} }))
const pageText = () => textOf(fakeDocument.body)
const alerts = () => findAll(fakeDocument.body, element => element.getAttribute('role') === 'alert').map(textOf)

describe('module sheet status', () => {
  it('shows 运行异常 with the reason and what happens next, and drops both once the module runs again', async () => {
    stubFetch(() => ({}))
    const { rerender } = await render(sheet(gone({ status: 'error', error: REASON })))
    expect(pageText()).toContain('运行异常')
    expect(alerts()).toEqual([`${REASON}${NEXT}`])

    await rerender(sheet(gone({ status: 'active', running: true, pid: 42 })))
    expect(pageText()).toContain('已启用')
    expect(pageText()).not.toContain('运行异常')
    expect(pageText()).not.toContain(REASON)
    expect(alerts()).toEqual([])
  })

  it('shows 启动中 without a reason for a module that has not ended, and 已停用 for a disabled one', async () => {
    stubFetch(() => ({}))
    const { rerender } = await render(sheet(gone({})))
    expect(pageText()).toContain('启动中')
    expect(alerts()).toEqual([])

    await rerender(sheet(gone({ enabled: false, status: 'disabled' })))
    expect(pageText()).toContain('已停用')
    expect(alerts()).toEqual([])
  })
})
