import { describe, expect, it } from 'vitest'
import type { ModuleInfo } from '../src/shared/types.ts'
import { frontendChoices, frontendsKey } from '../src/ui/features/settings/frontends.ts'

const simpleUi = { id: 'simple-ui', name: 'SimpleUI', builtin: true }
const workbench = { id: 'example-workbench', name: 'Example workbench', builtin: false }

function mod(id: string, enabled: boolean, frontend: boolean, version = '1.0.0'): ModuleInfo {
  return {
    manifest: {
      id,
      name: id,
      version,
      category: 'frontend',
      entry: 'index.js',
      contracts: [],
      ...(frontend ? { ui: { title: id, frontend: { version: 1, entry: 'index.html' } } } : {}),
    },
    dir: `/modules/${id}`,
    enabled,
    running: enabled,
    pid: null,
    status: enabled ? 'active' : 'disabled',
  }
}

describe('workbench frontends in settings', () => {
  it('marks the bundled frontend as the page that is open', () => {
    expect(frontendChoices([simpleUi, workbench])).toEqual([
      { ...simpleUi, current: true },
      { ...workbench, current: false },
    ])
  })

  it('hides the section when the open page is the only frontend', () => {
    expect(frontendChoices([simpleUi])).toBeNull()
    expect(frontendChoices([])).toBeNull()
  })

  it('hides the section while the list is not known', () => {
    expect(frontendChoices(null)).toBeNull()
  })

  it('offers a module frontend even when the bundled one is not listed', () => {
    expect(frontendChoices([workbench])).toEqual([{ ...workbench, current: false }])
  })

  it('reads the list again only when a frontend module changes', () => {
    const before = frontendsKey([mod('example-workbench', true, true), mod('serial', true, false)])
    expect(frontendsKey([mod('example-workbench', true, true), mod('serial', false, false)])).toBe(before)
    expect(frontendsKey([mod('example-workbench', false, true), mod('serial', true, false)])).not.toBe(before)
    expect(frontendsKey([mod('example-workbench', true, true, '1.1.0')])).not.toBe(before)
    expect(frontendsKey([mod('serial', true, false)])).not.toBe(before)
  })
})
