/** Versioned manager IPC messages for the generic console-backend capability. */

export const CONSOLE_BACKEND_PROTOCOL = 'boardlab.console-backend/1'

export interface ConsoleBackendHello {
  alias: string
  device: string | null
  baud: number
  transport: string
}

export interface ConsoleBackendOnlineEvent {
  aliases: string[]
  /** How many entries were not a non-empty string and were left out. */
  skipped: number
}

export type ConsoleBackendSessionEvent =
  | { type: 'hello', value: ConsoleBackendHello }
  | { type: 'history', value: string[] }
  | { type: 'output', value: Buffer }
  | { type: 'closed', value: string }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null
}

export function parseOnlineEvent(value: unknown): ConsoleBackendOnlineEvent | null {
  const input = record(value)
  if (!input || !Array.isArray(input.aliases)) return null
  const aliases = input.aliases.filter((alias): alias is string => typeof alias === 'string' && alias.length > 0)
  return { aliases: [...new Set(aliases)], skipped: input.aliases.length - aliases.length }
}

export function parseSessionEvent(type: string, value: unknown, fallbackAlias: string, transport: string): ConsoleBackendSessionEvent | null {
  if (type === 'hello') {
    const input = record(value)
    if (!input) return null
    const baud = typeof input.baud === 'number' && Number.isFinite(input.baud) && input.baud > 0 ? input.baud : 115200
    return {
      type,
      value: {
        alias: typeof input.alias === 'string' && input.alias ? input.alias : fallbackAlias,
        device: typeof input.device === 'string' ? input.device : null,
        baud,
        transport: typeof input.transport === 'string' && input.transport ? input.transport : transport,
      },
    }
  }
  if (type === 'history') {
    return { type, value: Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : [] }
  }
  if (type === 'output') {
    const input = record(value)
    const encoded = input?.dataBase64
    if (typeof encoded !== 'string' || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return null
    try {
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.toString('base64') !== encoded) return null
      return { type, value: bytes }
    } catch { return null }
  }
  if (type === 'closed') return { type, value: typeof value === 'string' ? value : 'closed' }
  return null
}
