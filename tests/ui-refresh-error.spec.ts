import { describe, expect, it } from 'vitest'
import { refreshErrorReason, refreshFailureNotice } from '../src/ui/app/refreshError.ts'

// fetch rejects with a TypeError ("Failed to fetch" in Chromium) when boardd cannot be reached.
const unreachable = new TypeError('Failed to fetch')

describe('UI refresh failures', () => {
  it('explains an unreachable boardd in Chinese instead of the browser text', () => {
    const reason = refreshErrorReason(unreachable)
    expect(reason).not.toContain('Failed to fetch')
    expect(reason).toContain('连不上 boardd')
    expect(reason).toContain('boardd 正在运行')
  })

  it('keeps the server message for other failures and has a fallback', () => {
    expect(refreshErrorReason(new Error('HTTP 503 服务不可用'))).toBe('HTTP 503 服务不可用')
    expect(refreshErrorReason(null)).toBe('原因不明，请确认 boardd 正在运行。')
  })

  it('shows a page that never loaded only in the panel, on every failure', () => {
    for (const failing of [false, true]) {
      const notice = refreshFailureNotice(unreachable, { loaded: false, failing })
      expect(notice.toast).toBeNull()
      expect(notice.panel).toBe(refreshErrorReason(unreachable))
    }
  })

  it('toasts once when a loaded page goes from working to failing', () => {
    const first = refreshFailureNotice(unreachable, { loaded: true, failing: false })
    expect(first.panel).toBeNull()
    expect(first.toast).toBe(`刷新失败，页面上的数据可能已过时：${refreshErrorReason(unreachable)}`)
    expect(first.toast).not.toContain('无法加载工作台')
  })

  it('stays quiet while a loaded page keeps failing', () => {
    expect(refreshFailureNotice(unreachable, { loaded: true, failing: true })).toEqual({ panel: null, toast: null })
    expect(refreshFailureNotice(new Error('HTTP 500'), { loaded: true, failing: true })).toEqual({ panel: null, toast: null })
  })
})
