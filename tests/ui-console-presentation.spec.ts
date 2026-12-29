import { describe, expect, it } from 'vitest'
import {
  classifyConsoleLine,
  decorateConsoleLine,
  isBootConsoleLine,
  splitConsoleChunk,
  trimConsoleLines,
} from '../src/ui/components/consolePresentation.ts'

describe('generic console presentation', () => {
  it('classifies error and warning text without module-specific rules', () => {
    expect(classifyConsoleLine('device ERROR: failed to boot')).toBe('error')
    expect(classifyConsoleLine('WARNING: retrying connection')).toBe('warning')
    expect(classifyConsoleLine('module says 警告，请检查电源')).toBe('warning')
    expect(classifyConsoleLine('ready for input')).toBe('normal')
  })

  it('keeps partial SSE chunks until a line ending arrives', () => {
    expect(splitConsoleChunk('', 'booting')).toEqual({ lines: [], remainder: 'booting' })
    expect(splitConsoleChunk('booting', ' now\nready')).toEqual({ lines: ['booting now'], remainder: 'ready' })
    expect(splitConsoleChunk('last', '', true)).toEqual({ lines: ['last'], remainder: '' })
  })

  it('marks generic boot milestones and preserves the original line', () => {
    const line = decorateConsoleLine('U-Boot SPL started', 4, 1_735_000_000_000)
    expect(line).toMatchObject({ id: 4, text: 'U-Boot SPL started', tone: 'normal', boot: true, receivedAt: 1_735_000_000_000 })
    expect(isBootConsoleLine('Linux kernel online')).toBe(true)
    expect(isBootConsoleLine('application ready')).toBe(false)
  })

  it('keeps the most recent output within the bounded console buffer', () => {
    const lines = [
      decorateConsoleLine('old', 1, 1),
      decorateConsoleLine('new', 2, 2),
    ]
    expect(trimConsoleLines(lines, 4).map(line => line.text)).toEqual(['new'])
  })
})
