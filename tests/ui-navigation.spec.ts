import { describe, expect, it } from 'vitest'
import { sectionHash, visibleTabCount } from '../src/ui/app/navigation.ts'

describe('header navigation layout', () => {
  it('builds section hashes without changing subroutes', () => {
    expect(sectionHash('boards')).toBe('#boards')
    expect(sectionHash('modules', 'installed')).toBe('#modules/installed')
  })

  it('keeps every tab when the measured rail has room', () => {
    expect(visibleTabCount([40, 56, 48], 160, 48, 4)).toBe(3)
  })

  it('reserves the more control before hiding tabs', () => {
    expect(visibleTabCount([40, 56, 48], 120, 48, 4)).toBe(1)
    expect(visibleTabCount([40, 56, 48], 80, 48, 4)).toBe(0)
  })
})
