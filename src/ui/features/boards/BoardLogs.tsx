import { useEffect, useMemo, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { Button, SearchField, Segmented } from '../../components/index.ts'
import { createLogRequests, EMPTY_LOG_VIEW, pickLogDie, readableLogChips, staleLogNotice, type LogView } from './boardLog.ts'
import { filterLogLines } from './logLines.ts'
import { overridable } from '../../frontend/overridable.tsx'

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

export const BoardLogs = overridable('BoardLogs', function BoardLogs({ board }: { board: Board }) {
  const chips = readableLogChips(board)
  const [chosen, setChosen] = useState(chips[0]?.die)
  const die = pickLogDie(chips, chosen)
  const [query, setQuery] = useState('')
  const { view, reload } = useBoardLog(board.name, die)

  const shown = view.die === die ? view : EMPTY_LOG_VIEW
  const lines = shown.lines ?? []
  const filtered = filterLogLines(lines, query)

  return (
    <div className="board-log-workbench">
      <div className="board-log-toolbar">
        {chips.length > 1 && die !== undefined && (
          <Segmented label="选择串口" options={chips.map(chip => ({ key: chip.die, label: chip.die }))} value={die} onChange={setChosen} />
        )}
        <Button className="board-log-refresh" disabled={die === undefined || shown.loading} aria-busy={shown.loading} onClick={reload}>
          刷新
        </Button>
      </div>
      <SearchField value={query} onChange={setQuery} placeholder="搜索日志关键词" label="搜索日志" />
      {shown.error && shown.lines && (
        <div className="board-log-notice" role="alert">{staleLogNotice(shown.error)}</div>
      )}
      {die === undefined ? <div className="board-log-empty" role="status">没有可以读取的串口。</div>
        : !shown.lines ? (
          shown.error
            ? <div className="board-log-empty" role="alert">无法读取日志：{shown.error}</div>
            : <div className="board-log-empty" role="status">加载中…</div>
        )
          : filtered.length === 0 ? <div className="board-log-empty" role="status">{lines.length ? '没有匹配的日志。' : '没有日志。'}</div>
            : (
              <pre className="board-log-lines" tabIndex={0} aria-label="串口日志">
                {filtered.map(({ line, number }) => (
                  <span className="board-log-line" key={number}>
                    <span className="board-log-number" aria-hidden="true">{number}</span>
                    <span className="board-log-text">{line}</span>
                  </span>
                ))}
              </pre>
            )}
    </div>
  )
})
