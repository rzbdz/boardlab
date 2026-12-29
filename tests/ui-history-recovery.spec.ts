import { describe, expect, it } from 'vitest'
import { historyLoadErrorMessage, nextHistoryLimit } from '../src/ui/features/history/historyRecovery.ts'

describe('history recovery helpers', () => {
  it('keeps a readable API failure for the retry state', () => {
    expect(historyLoadErrorMessage(new Error('连接中断'))).toBe('连接中断')
    expect(historyLoadErrorMessage({})).toBe('无法加载历史记录。')
  })

  it('advances pagination by one page', () => {
    expect(nextHistoryLimit(50)).toBe(100)
    expect(nextHistoryLimit(100, 25)).toBe(125)
  })
})
