/** Generic console event decoration. It deliberately knows only text and optional event metadata. */
export type ConsoleLevel = 'info' | 'warning' | 'error'

export interface ConsoleEvent {
  text: string
  timestamp?: string | null
  level?: ConsoleLevel
  phase?: string | null
}

export function asConsoleEvent(value: unknown): ConsoleEvent {
  if (typeof value === 'string') return { text: value }
  if (!value || typeof value !== 'object') return { text: String(value ?? '') }
  const event = value as Record<string, unknown>
  return {
    text: typeof event.text === 'string' ? event.text : '',
    timestamp: typeof event.timestamp === 'string' ? event.timestamp : null,
    level: event.level === 'warning' || event.level === 'error' ? event.level : 'info',
    phase: typeof event.phase === 'string' ? event.phase : null,
  }
}

export function consoleLines(event: ConsoleEvent): ConsoleEvent[] {
  const chunks = event.text.split(/\r?\n/)
  if (chunks.length > 1 && chunks[chunks.length - 1] === '') chunks.pop()
  return chunks.map(text => ({ ...event, text }))
}

export function formatConsoleTimestamp(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

const HIGHLIGHT = /\b(error|failed|failure|warning|warn|panic|timeout|timed out)\b/gi

export interface ConsoleToken { text: string, emphasis: 'normal' | 'warning' | 'error' }

export function highlightConsoleText(text: string): ConsoleToken[] {
  const tokens: ConsoleToken[] = []
  let cursor = 0
  for (const match of text.matchAll(HIGHLIGHT)) {
    const start = match.index ?? 0
    if (start > cursor) tokens.push({ text: text.slice(cursor, start), emphasis: 'normal' })
    const word = match[0]!
    const emphasis = /error|failed|failure|panic|timeout|timed out/i.test(word) ? 'error' : 'warning'
    tokens.push({ text: word, emphasis })
    cursor = start + word.length
  }
  if (cursor < text.length) tokens.push({ text: text.slice(cursor), emphasis: 'normal' })
  return tokens.length ? tokens : [{ text, emphasis: 'normal' }]
}
