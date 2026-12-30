import { randomUUID } from 'node:crypto'
import type { BoardEvent } from '../../shared/types.ts'

export const MODULE_EVENTS_CONTRACT = 'module.events@1'
export const MODULE_EVENT_TYPES = ['changed', 'scan', 'lease-granted', 'lease-stolen'] as const
export type ModuleEventType = typeof MODULE_EVENT_TYPES[number]
export interface ModuleEventEnvelope {
  contract: typeof MODULE_EVENTS_CONTRACT
  id: string
  at: string
  event: BoardEvent
}

export function moduleEventEnvelope(event: BoardEvent, at = new Date().toISOString()): ModuleEventEnvelope {
  return { contract: MODULE_EVENTS_CONTRACT, id: randomUUID(), at, event }
}

/**
 * The known types of a `$/subscribeEvents` request. Unknown types are dropped so that a module written for a newer
 * boardd still gets the events this one has; anything but an array of strings subscribes to nothing.
 */
export function parseModuleEventTypes(types: unknown): ModuleEventType[] {
  if (!Array.isArray(types) || !types.every(type => typeof type === 'string')) return []
  return [...new Set(types)].filter((type): type is ModuleEventType => (MODULE_EVENT_TYPES as readonly string[]).includes(type))
}
