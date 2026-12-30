import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('Modern feature visual parity contract', () => {
  it('keeps the four feature roots independently addressable', () => {
    expect(read('src/ui/features/history/HistoryPage.tsx')).toContain('data-modern-region="history"')
    expect(read('src/ui/features/modules/ModulesPage.tsx')).toContain('data-modern-region="modules"')
    expect(read('src/ui/features/scan/ScanPage.tsx')).toContain('data-modern-region="scan"')
    expect(read('src/ui/features/settings/SettingsPage.tsx')).toContain('data-modern-region="settings"')
  })

  it('retains the Modern page primitives for each feature', () => {
    const history = read('src/ui/styles/history.css')
    const modules = read('src/ui/styles/module-parity.css')
    const scan = read('src/ui/styles/scan.css')
    const settings = read('src/ui/styles/settings.css')

    expect(history).toMatch(/hist-row::before[\s\S]*history-line/)
    expect(modules).toMatch(/module-grid[\s\S]*repeat\(auto-fill/)
    expect(scan).toMatch(/scan-slot-row\[aria-checked="true"\]/)
    expect(settings).toMatch(/settings-frontend-option:has\(input:checked\)::after/)
  })
})
