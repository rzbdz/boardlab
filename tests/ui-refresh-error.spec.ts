import { describe, expect, it } from 'vitest'
import { refreshErrorMessage } from '../src/ui/app/refreshError.ts'

describe('UI refresh error visibility', () => {
  it('keeps a useful transport error for the shell', () => {
    expect(refreshErrorMessage(new TypeError('Failed to fetch'))).toBe('无法加载工作台：Failed to fetch')
    expect(refreshErrorMessage(new Error('HTTP 503 服务不可用'))).toContain('HTTP 503 服务不可用')
  })

  it('provides a fallback when the failure has no message', () => {
    expect(refreshErrorMessage(null)).toBe('无法加载工作台，请检查 boardd 是否正在运行。')
  })
})
