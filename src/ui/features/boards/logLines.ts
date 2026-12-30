/** Line filtering for the board log tab. */

export interface NumberedLine {
  line: string
  number: number
}

/** Numbers the lines from 1 and keeps those containing the trimmed query, ignoring case. */
export function filterLogLines(lines: string[], query: string): NumberedLine[] {
  const text = query.trim().toLowerCase()
  return lines.map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.toLowerCase().includes(text))
}
