/** Slot capability and config helpers shared across BoardService. */
import type { Slot } from '../shared/types.ts'

/**
 * Capability rule for `lab.power@1` slots:
 * - `canReset` when `config` has a non-empty trimmed string value under any key starting with `reset`;
 * - `canFastboot` when `config` has a non-empty trimmed string value under any key starting with `fastboot`.
 */
export function slotCapabilities(config: Record<string, string>): { canReset: boolean, canFastboot: boolean } {
  let canReset = false
  let canFastboot = false
  for (const [key, value] of Object.entries(config)) {
    if (typeof value !== 'string' || !value.trim()) continue
    if (key.startsWith('reset')) canReset = true
    if (key.startsWith('fastboot')) canFastboot = true
  }
  return { canReset, canFastboot }
}

export function parseSlotConfig(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k && typeof v === 'string' && v.trim()) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

export function rowToSlot(row: Record<string, unknown>): Slot {
  const config = parseSlotConfig(row.config)
  const { canReset, canFastboot } = slotCapabilities(config)
  return {
    slot: Number(row.slot),
    module: String(row.module),
    label: typeof row.label === 'string' && row.label ? row.label : null,
    config,
    device: typeof row.device === 'string' && row.device ? row.device : null,
    confirmedAt: typeof row.confirmed_at === 'string' && row.confirmed_at ? row.confirmed_at : null,
    canReset,
    canFastboot,
  }
}
