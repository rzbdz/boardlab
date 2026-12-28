import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkBoardlabUpdate, parseSyncInterval, syncModuleSources } from '../src/ui/features/settings/settingsState.ts'

afterEach(() => vi.unstubAllGlobals())

function respondWith(payload: unknown, status = 200) {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const fetch = vi.fn(async () => Response.json(payload, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('settings sync interval', () => {
  it.each([['1', 1], ['43200', 43200], [' 15 ', 15]])('accepts %j as %i minutes', (text, expected) => {
    expect(parseSyncInterval(text)).toBe(expected)
  })

  it.each(['', '0', '43201', '-5', '1.5', '1e2', '0x10', '1 5', '15 minutes'])('rejects %j instead of silently changing it', text => {
    expect(parseSyncInterval(text)).toBeNull()
  })
})

describe('settings manual operations', () => {
  it('checks BoardLab without syncing sources and reports a failed check from an HTTP 200 response', async () => {
    const fetch = respondWith({ boardlab: { status: 'error', error: '无法连接更新来源' } })

    await expect(checkBoardlabUpdate()).rejects.toThrow('无法连接更新来源')
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/updates/check', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ syncSources: false }),
    }))
  })

  it('distinguishes an unavailable check result from a completed check', async () => {
    respondWith({ boardlab: { status: 'unknown' } })
    await expect(checkBoardlabUpdate()).resolves.toBe('当前无法确认 BoardLab 是否有更新。')

    respondWith({ boardlab: { status: 'up-to-date' } })
    await expect(checkBoardlabUpdate()).resolves.toBe('已完成 BoardLab 更新检查。')
  })

  it('reports partial sync failure even when the endpoint succeeds', async () => {
    const fetch = respondWith({ results: [{ id: 'first', ok: true }, { id: 'second', ok: false }] })

    await expect(syncModuleSources()).rejects.toThrow('模块源同步：1 个成功，1 个失败。请前往模块来源查看详情。')
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/modules/sources/sync', expect.objectContaining({
      method: 'POST', body: '{}',
    }))
  })

  it('distinguishes syncing zero enabled sources from a successful sync', async () => {
    respondWith({ results: [] })
    await expect(syncModuleSources()).resolves.toBe('没有已启用的模块源，无需同步。')

    respondWith({ results: [{ id: 'first', ok: true }] })
    await expect(syncModuleSources()).resolves.toBe('已同步 1 个模块源。')
  })

  it('surfaces malformed success responses and HTTP errors', async () => {
    respondWith({ results: [{ ok: 'yes' }] })
    await expect(syncModuleSources()).rejects.toThrow('无法确认模块源同步结果，请重试。')

    respondWith({ error: '同步服务暂不可用' }, 503)
    await expect(syncModuleSources()).rejects.toThrow('同步服务暂不可用')
  })
})
