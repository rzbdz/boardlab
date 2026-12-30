import { describe, expect, it } from 'vitest'
import { filterLogLines } from '../src/ui/features/boards/logLines.ts'

const lines = ['U-Boot 2025.10', 'Starting Linux kernel', 'linux: booted', 'login:']

describe('board log filtering', () => {
  it('returns every line, numbered from 1, for an empty query', () => {
    expect(filterLogLines(lines, '')).toEqual(lines.map((line, index) => ({ line, number: index + 1 })))
    expect(filterLogLines(lines, '   ')).toHaveLength(lines.length)
  })

  it('matches ignoring case and surrounding spaces, keeping original numbers', () => {
    expect(filterLogLines(lines, '  LINUX ')).toEqual([
      { line: 'Starting Linux kernel', number: 2 },
      { line: 'linux: booted', number: 3 },
    ])
  })

  it('returns an empty list when nothing matches', () => {
    expect(filterLogLines(lines, 'panic')).toEqual([])
    expect(filterLogLines([], 'linux')).toEqual([])
  })
})
