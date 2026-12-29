import { useEffect, useMemo, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { SearchField } from '../../components/index.ts'

type LogResult = { lines: string[] } | { error: string }

export function BoardLogs({ board }: { board: Board }) {
  const boardName = board.name
  const dies = useMemo(() => board.chips.map(chip => chip.die), [board.chips])
  const [selectedDie, setSelectedDie] = useState<string | undefined>(dies[0])
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<LogResult | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (selectedDie && !dies.includes(selectedDie)) setSelectedDie(dies[0])
  }, [dies, selectedDie])

  useEffect(() => {
    let current = true
    setResult(null)
    void api.log(boardName, selectedDie).then(
      value => { if (current) setResult(value) },
      (error: Error) => { if (current) setResult({ error: error.message }) },
    )
    return () => { current = false }
  }, [boardName, selectedDie, retry])

  const text = query.trim().toLowerCase()
  const lines = result && 'lines' in result ? result.lines : []
  const filtered = lines.map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.toLowerCase().includes(text))

  return (
    <div className="board-log-workbench">
      {dies.length > 1 && (
        <div className="console-bar-right" role="group" aria-label="日志芯片切换">
          {dies.map(die => (
            <button key={die} type="button" className={"console-die-btn " + (selectedDie === die ? 'active' : '')} onClick={() => setSelectedDie(die)}>
              {die}
            </button>
          ))}
        </div>
      )}
      <SearchField value={query} onChange={setQuery} placeholder="搜索日志关键词" label="搜索日志" />
      {!result ? <div className="board-log-empty" role="status">加载中…</div>
        : 'error' in result ? (
          <div className="board-log-empty" role="alert">
            <span>无法读取日志：{result.error}</span>
            <button type="button" className="btn btn-secondary" onClick={() => setRetry(value => value + 1)}>重试</button>
          </div>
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
}
