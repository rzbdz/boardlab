import { describe, expect, it } from 'vitest'
import { parseSyncInterval } from '../src/ui/features/settings/settingsState.ts'

describe('settings feedback helpers', () => {
  it('accepts only integer sync intervals within bounds', () => {
    expect(parseSyncInterval('15')).toBe(15)
    expect(parseSyncInterval(' 15 ')).toBe(15)
    expect(parseSyncInterval('')).toBeNull()
    expect(parseSyncInterval('0')).toBeNull()
    expect(parseSyncInterval('43201')).toBeNull()
    expect(parseSyncInterval('1.5')).toBeNull()
  })
})
