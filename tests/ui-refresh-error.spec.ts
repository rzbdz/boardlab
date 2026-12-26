import { describe, expect, it } from 'vitest'
import { refreshErrorMessage } from '../src/ui/app/refreshError.ts'
import { RefreshError } from '../src/ui/app/RefreshError.tsx'
import { createElement } from 'react'

describe('UI refresh error visibility', () => {
  it('keeps a useful transport error for the shell', () => {
    expect(refreshErrorMessage(new TypeError('Failed to fetch'))).toBe('无法加载工作台：Failed to fetch')
    expect(refreshErrorMessage(new Error('HTTP 503 服务不可用'))).toContain('HTTP 503 服务不可用')
  })

  it('provides a fallback when the failure has no message', () => {
    expect(refreshErrorMessage(null)).toBe('无法加载工作台，请检查 boardd 是否正在运行。')
  })

  it('renders a retry action with the readable failure', () => {
    const retry = () => undefined
    const element = RefreshError({ message: '无法加载工作台：Failed to fetch', onRetry: retry })
    expect(element.props.title).toBe('工作台暂时不可用')
    expect(element.props.description).toBe('无法加载工作台：Failed to fetch')
    expect(element.props.action.props.children).toBe('重试')
    expect(element.props.action.props.onClick).toBe(retry)
    expect(createElement).toBeDefined()
  })
})
