import { describe, expect, it } from 'vitest'
import { menuItemAriaChecked, menuItemRole } from '../src/ui/components/Menu.tsx'

describe('menu item accessibility semantics', () => {
  it('uses menuitemradio and exposes checked state for checked items', () => {
    const item = { label: '深色', checked: true, onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitemradio')
    expect(menuItemAriaChecked(item)).toBe(true)
  })

  it('preserves an unchecked radio item state', () => {
    const item = { label: '浅色', checked: false, onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitemradio')
    expect(menuItemAriaChecked(item)).toBe(false)
  })

  it('keeps action items without a checked state as menuitem', () => {
    const item = { label: '退出', onSelect: () => {} }
    expect(menuItemRole(item)).toBe('menuitem')
    expect(menuItemAriaChecked(item)).toBeUndefined()
  })
})
