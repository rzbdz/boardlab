import { describe, expect, it } from 'vitest'
import { parseHash, sectionHash, visibleTabCount } from '../src/ui/app/navigation.ts'

describe('shell hash routes', () => {
  it('defaults to boards for an empty hash', () => {
    expect(parseHash('')).toEqual({ section: 'boards', subRoute: '' })
  })

  it('preserves module keys and nested paths in bookmarks', () => {
    const hash = sectionHash('example-module', 'detail/a%20b')
    expect(hash).toBe('#example-module/detail/a%20b')
    expect(parseHash(hash)).toEqual({ section: 'example-module', subRoute: 'detail/a%20b' })
    expect(sectionHash('boards')).toBe('#boards')
  })
})

describe('top navigation overflow', () => {
  it('keeps every link when the links and gaps fit without a trigger', () => {
    expect(visibleTabCount([70, 85, 105], 268, 64, 4)).toBe(3)
  })

  it('makes room for the More button and keeps the original order', () => {
    expect(visibleTabCount([70, 85, 105], 227, 64, 4)).toBe(2)
    expect(visibleTabCount([70, 85, 105], 226, 64, 4)).toBe(1)
  })

  it('puts every link in the menu when the first one is too wide', () => {
    expect(visibleTabCount([400, 60], 220, 64, 4)).toBe(0)
    expect(visibleTabCount([], 0, 64, 4)).toBe(0)
  })
})
