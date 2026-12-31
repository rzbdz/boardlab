/** The state and operations of a board's 日志 tab: which port, the search, the lines read and 刷新. */
import { useEffect, useMemo, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { boardLogStatus, createLogRequests, EMPTY_LOG_VIEW, pickLogDie, readableLogChips, staleLogNotice, type BoardLogStatus, type LogView } from './boardLog.ts'
import { filterLogLines, type NumberedLine } from './logLines.ts'

function useBoardLog(boardName: string, die: string | undefined) {
  const [view, setView] = useState<LogView>(EMPTY_LOG_VIEW)
  const requests = useMemo(() => createLogRequests(chip => api.log(boardName, chip), setView), [boardName])
  useEffect(() => () => requests.cancel(), [requests])
  // Loads when the port changes only, not on every refresh of the shell's state.
  useEffect(() => {
    if (die !== undefined) void requests.load(die)
  }, [requests, die])
  return { view, reload: () => { if (die !== undefined) void requests.load(die) } }
}

export interface BoardLogsModel {
  /** The dies whose log can be read. */
  dies: string[]
  /** The die shown; undefined when none can be read. */
  die: string | undefined
  setDie: (die: string) => void
  query: string
  setQuery: (query: string) => void
  /** The last read of `die`, while it runs and after it failed. */
  view: LogView
  /** The lines that match the search, numbered from the start of the log. */
  lines: NumberedLine[]
  /** What to show in place of the lines; null when there are lines. */
  status: BoardLogStatus | null
  /** Shown above old lines after a refresh failed. */
  notice: string | null
  /** Reads the log of `die` again. */
  reload: () => void
}

/** The 日志 tab's view model; remount it (key it by board) for another board. */
export function useBoardLogs(board: Board): BoardLogsModel {
  const chips = readableLogChips(board)
  const [chosen, setChosen] = useState(chips[0]?.die)
  const die = pickLogDie(chips, chosen)
  const [query, setQuery] = useState('')
  const { view, reload } = useBoardLog(board.name, die)

  const shown = view.die === die ? view : EMPTY_LOG_VIEW
  const lines = filterLogLines(shown.lines ?? [], query)

  return {
    dies: chips.map(chip => chip.die),
    die,
    setDie: setChosen,
    query,
    setQuery,
    view: shown,
    lines,
    status: boardLogStatus(die, shown, lines.length),
    notice: shown.error && shown.lines ? staleLogNotice(shown.error) : null,
    reload,
  }
}
