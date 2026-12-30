import { afterEach, describe, expect, it } from 'vitest'
import { button, cleanup, click, dispatch, FakeEvent, fakeDocument, findAll, act, h, render, stubFetch, textOf, typeInto, waitFor } from './helpers/ui-dom.ts'
import { parseSyncInterval } from '../src/ui/features/settings/settingsState.ts'
import { SettingsPage } from '../src/ui/features/settings/SettingsPage.tsx'
import { inShell, testState } from './helpers/ui-shell.ts'

afterEach(cleanup)

describe('settings feedback helpers', () => {
  it('accepts only integer sync intervals within bounds', () => {
    expect(parseSyncInterval('15')).toBe(15)
    expect(parseSyncInterval(' 15 ')).toBe(15)
    expect(parseSyncInterval('')).toBeNull()
    expect(parseSyncInterval('0')).toBeNull()
    expect(parseSyncInterval('43201')).toBeNull()
    expect(parseSyncInterval('1.5')).toBeNull()
  })
})

describe('module sync interval in settings', () => {
  const syncPosts: unknown[] = []

  async function mountSettings() {
    syncPosts.length = 0
    stubFetch((url, init) => {
      if (url.endsWith('/api/settings/module-sync')) syncPosts.push(JSON.parse(String(init.body)))
      if (url.endsWith('/api/frontends')) return { frontends: [] }
      return {}
    })
    const state = testState({ moduleSync: { enabled: true, intervalMinutes: 60, lastAutoSyncAt: null, lastAutoSyncOk: null, lastAutoSyncMessage: null } })
    await render(inShell(h(SettingsPage), { state }))
  }
  const field = () => findAll(fakeDocument.body, element => element.getAttribute('id') === 'settings-sync-minutes')[0]!
  const save = () => button('保存')
  const submit = async () => {
    const [form] = findAll(fakeDocument.body, element => element.nodeName === 'FORM' && findAll(element, child => child === field()).length > 0)
    await act(async () => dispatch(form!, new FakeEvent('submit')))
  }

  it('marks a bad interval and keeps 保存 disabled', async () => {
    await mountSettings()
    for (const text of ['0', '', '43201']) {
      await typeInto(field(), text)
      expect(field().getAttribute('aria-invalid')).toBe('true')
      expect(save().hasAttribute('disabled')).toBe(true)
      expect(textOf(fakeDocument.body)).toContain('请输入 1 到 43200 之间的整数分钟')
      await submit()
      expect(syncPosts).toEqual([])
    }
  })

  it('saves a good interval as a number', async () => {
    await mountSettings()
    await typeInto(field(), '15')
    expect(field().hasAttribute('aria-invalid')).toBe(false)
    expect(save().hasAttribute('disabled')).toBe(false)
    await submit()
    await waitFor(() => expect(syncPosts).toEqual([{ enabled: true, intervalMinutes: 15 }]))
  })

  it('saves switching the sync off even with a bad interval', async () => {
    await mountSettings()
    await typeInto(field(), '0')
    await click(findAll(fakeDocument.body, element => element.getAttribute('role') === 'switch')[0]!)
    expect(field().hasAttribute('aria-invalid')).toBe(false)
    expect(save().hasAttribute('disabled')).toBe(false)
    await submit()
    await waitFor(() => expect(syncPosts).toEqual([{ enabled: false }]))
  })
})
