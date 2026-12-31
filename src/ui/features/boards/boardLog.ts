/** Which serial ports of a board have a readable log, and the requests that load it. */
import type { Board, Chip } from '../../../shared/types.ts'

/**
 * Ports boardd can return a log for. It reads the log through the console backend, which answers only for a port
 * with a bound device (an offline port gets a 400); a remote board also needs its peer connected and console
 * permission on the token.
 */
export function readableLogChips(board: Board): Chip[] {
  const remote = board.remote
  if (remote && (!remote.connected || !remote.permissions.consoleRead)) return []
  return board.chips.filter(chip => chip.online)
}

/** The 日志 tab is offered only when at least one port can be read. */
export function offersBoardLogs(board: Board): boolean {
  return readableLogChips(board).length > 0
}

/** The port to show: the one chosen while it can still be read, else the first readable one. */
export function pickLogDie(chips: Chip[], chosen: string | undefined): string | undefined {
  return chips.some(chip => chip.die === chosen) ? chosen : chips[0]?.die
}

export interface LogView {
  die: string | undefined
  /** The last lines read for `die`; kept while a refresh runs or after it failed. */
  lines: string[] | null
  error: string | null
  loading: boolean
}

export const EMPTY_LOG_VIEW: LogView = { die: undefined, lines: null, error: null, loading: false }

export function logErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '无法读取日志。'
}

/**
 * Loads a board's log, one port at a time. Only the newest request may change the view: an older answer that
 * arrives late, after a switch of port or another refresh, is dropped.
 */
export function createLogRequests(fetchLog: (die: string) => Promise<{ lines: string[] }>, onChange: (view: LogView) => void) {
  let latest = 0
  let view = EMPTY_LOG_VIEW
  const set = (next: LogView) => {
    view = next
    onChange(view)
  }
  return {
    load(die: string): Promise<void> {
      const id = ++latest
      const same = view.die === die
      set({ die, lines: same ? view.lines : null, error: same ? view.error : null, loading: true })
      return fetchLog(die).then(
        result => { if (id === latest) set({ die, lines: result.lines, error: null, loading: false }) },
        (error: unknown) => { if (id === latest) set({ ...view, error: logErrorMessage(error), loading: false }) },
      )
    },
    /** Drops every answer still on its way, for example when the view goes away. */
    cancel() {
      latest++
    },
    get view() {
      return view
    },
  }
}

/** Shown above the old lines when a refresh failed, so they are not taken for the current log. */
export function staleLogNotice(error: string): string {
  return `刷新失败：${error.replace(/[。.]+$/, '')}。下面是之前读到的日志。`
}

/** What the log tab shows instead of lines: no readable port, loading, an error, or nothing (matching). */
export type BoardLogStatus =
  | { kind: 'no-port' }
  | { kind: 'loading' }
  | { kind: 'error', error: string }
  | { kind: 'empty' }
  | { kind: 'no-match' }

/** The message in place of the lines, or null when there are lines to show. */
export function boardLogStatus(die: string | undefined, view: LogView, matching: number): BoardLogStatus | null {
  if (die === undefined) return { kind: 'no-port' }
  if (!view.lines) return view.error ? { kind: 'error', error: view.error } : { kind: 'loading' }
  if (matching === 0) return view.lines.length ? { kind: 'no-match' } : { kind: 'empty' }
  return null
}
