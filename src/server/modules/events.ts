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
