/** The 日志 tab of the board sheet: port switch and 刷新, search, notices and the lines. */
import type { Board } from '../../../shared/types.ts'
import { Button, SearchField, Segmented } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import type { BoardLogStatus } from './boardLog.ts'
import type { NumberedLine } from './logLines.ts'
import { useBoardLogs } from './useBoardLogs.ts'

export interface BoardLogToolbarProps {
  /** The dies whose log can be read; the switch shows when there are two or more. */
  dies: string[]
  die: string | undefined
  onDie: (die: string) => void
  /** Whether a read is running. */
  loading: boolean
  onRefresh: () => void
}

/** The die switch and 刷新. */
export const BoardLogToolbar = overridable('BoardLogToolbar', function BoardLogToolbar({ dies, die, onDie, loading, onRefresh }: BoardLogToolbarProps) {
  return (
    <div className="board-log-toolbar">
      {dies.length > 1 && die !== undefined && (
        <Segmented label="选择串口" options={dies.map(item => ({ key: item, label: item }))} value={die} onChange={onDie} />
      )}
      <Button className="board-log-refresh" disabled={die === undefined || loading} aria-busy={loading} onClick={onRefresh}>
        刷新
      </Button>
    </div>
  )
})

export interface BoardLogSearchProps {
  query: string
  onQuery: (query: string) => void
}

/** The search over the lines read. */
export const BoardLogSearch = overridable('BoardLogSearch', function BoardLogSearch({ query, onQuery }: BoardLogSearchProps) {
  return <SearchField value={query} onChange={onQuery} placeholder="搜索日志关键词" label="搜索日志" />
})

export interface BoardLogNoticeProps {
  /** From `staleLogNotice`. */
  text: string
}

/** Above old lines after a refresh failed, so they are not taken for the current log. */
export const BoardLogNotice = overridable('BoardLogNotice', function BoardLogNotice({ text }: BoardLogNoticeProps) {
  return <div className="board-log-notice" role="alert">{text}</div>
})

export interface BoardLogMessageProps {
  status: BoardLogStatus
}

/** In place of the lines: no readable port, loading, why it failed, or no (matching) lines. */
export const BoardLogMessage = overridable('BoardLogMessage', function BoardLogMessage({ status }: BoardLogMessageProps) {
  switch (status.kind) {
    case 'no-port': return <div className="board-log-empty" role="status">没有可以读取的串口。</div>
    case 'error': return <div className="board-log-empty" role="alert">无法读取日志：{status.error}</div>
    case 'loading': return <div className="board-log-empty" role="status">加载中…</div>
    case 'no-match': return <div className="board-log-empty" role="status">没有匹配的日志。</div>
    case 'empty': return <div className="board-log-empty" role="status">没有日志。</div>
  }
})

export interface BoardLogLinesProps {
  /** The lines to show with their number in the log. */
  lines: NumberedLine[]
}

/** The lines, numbered. */
export const BoardLogLines = overridable('BoardLogLines', function BoardLogLines({ lines }: BoardLogLinesProps) {
  return (
    <pre className="board-log-lines" tabIndex={0} aria-label="串口日志">
      {lines.map(({ line, number }) => (
        <span className="board-log-line" key={number}>
          <span className="board-log-number" aria-hidden="true">{number}</span>
          <span className="board-log-text">{line}</span>
        </span>
      ))}
    </pre>
  )
})

export interface BoardLogsProps {
  board: Board
}

export const BoardLogs = overridable('BoardLogs', function BoardLogs({ board }: BoardLogsProps) {
  const logs = useBoardLogs(board)
  return (
    <div className="board-log-workbench">
      <BoardLogToolbar dies={logs.dies} die={logs.die} onDie={logs.setDie} loading={logs.view.loading} onRefresh={logs.reload} />
      <BoardLogSearch query={logs.query} onQuery={logs.setQuery} />
      {logs.notice && <BoardLogNotice text={logs.notice} />}
      {logs.status ? <BoardLogMessage status={logs.status} /> : <BoardLogLines lines={logs.lines} />}
    </div>
  )
})
