import { describe, expect, it } from 'vitest'
import { asConsoleEvent, consoleLines, formatConsoleTimestamp, highlightConsoleText } from '../src/ui/components/consoleFormat.ts'

describe('generic console UX decoration', () => {
  it('accepts plain stream text and optional event metadata', () => {
    expect(asConsoleEvent('boot complete')).toEqual({ text: 'boot complete' })
    expect(asConsoleEvent({ text: 'warning: slow', timestamp: '2026-12-26T10:20:30.000Z', level: 'warning', phase: 'boot' })).toMatchObject({
      text: 'warning: slow', timestamp: '2026-12-26T10:20:30.000Z', level: 'warning', phase: 'boot',
    })
    expect(consoleLines({ text: 'one\ntwo', phase: 'scan' })).toEqual([
      { text: 'one', phase: 'scan' }, { text: 'two', phase: 'scan' },
    ])
  })

  it('formats timestamps and highlights generic warning and error words', () => {
    expect(formatConsoleTimestamp('2026-12-26T10:20:30.000Z')).toMatch(/^\d{2}:\d{2}:\d{2}$/)
    expect(highlightConsoleText('warning then ERROR and panic')).toEqual([
      { text: 'warning', emphasis: 'warning' },
      { text: ' then ', emphasis: 'normal' },
      { text: 'ERROR', emphasis: 'error' },
      { text: ' and ', emphasis: 'normal' },
      { text: 'panic', emphasis: 'error' },
    ])
  })
})
