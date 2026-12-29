/** Generic presentation helpers for serial console lines. */

export type ConsoleLineTone = 'normal' | 'warning' | 'error'

export interface ConsoleLine {
  id: number
  text: string
  receivedAt: number
  tone: ConsoleLineTone
  boot: boolean
}

const ERROR_WORDS = /\b(?:error|fatal|panic|failed|failure|exception|traceback)\b|错误|失败|异常|崩溃|恐慌/i
const WARNING_WORDS = /\b(?:warn|warning|notice)\b|警告|注意/i
const BOOT_MARKERS = /\b(?:rom|spl|u-?boot|boot(?:ing|ed)?|firmware|kernel|linux)\b|启动|固件|内核/i

/** Classify text without depending on a particular board, module, or firmware vendor. */
export function classifyConsoleLine(text: string): ConsoleLineTone {
  if (ERROR_WORDS.test(text)) return 'error'
  if (WARNING_WORDS.test(text)) return 'warning'
  return 'normal'
}

/** Mark common boot milestones for a subtle visual rail while keeping the content unchanged. */
export function isBootConsoleLine(text: string): boolean {
  return BOOT_MARKERS.test(text)
}

export function decorateConsoleLine(text: string, id: number, receivedAt = Date.now()): ConsoleLine {
  return { id, text, receivedAt, tone: classifyConsoleLine(text), boot: isBootConsoleLine(text) }
}

export function splitConsoleChunk(buffer: string, chunk: string, flush = false): { lines: string[], remainder: string } {
  const normalized = `${buffer}${chunk}`.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  const parts = normalized.split('\n')
  if (flush) return { lines: parts, remainder: '' }
  return { lines: parts.slice(0, -1), remainder: parts.at(-1) ?? '' }
}

export function formatConsoleTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(timestamp)
}

/** Keep the same bounded output behaviour as the previous pre-based renderer. */
export function trimConsoleLines(lines: ConsoleLine[], maxCharacters = 200_000): ConsoleLine[] {
  let characters = 0
  let first = lines.length
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    characters += lines[index].text.length + 1
    if (characters > maxCharacters) break
    first = index
  }
  return lines.slice(first)
}
