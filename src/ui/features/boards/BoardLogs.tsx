import { useEffect, useMemo, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { SearchField } from '../../components/index.ts'

export function BoardLogs({ board }: { board: Board }) {
  const [lines, setLines] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    void api.log(board.name, board.chips[0]?.die).then(result => setLines(result.lines)).finally(() => setLoading(false))
  }, [board.name, board.chips])

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase()
    return text ? lines.filter(line => line.toLowerCase().includes(text)) : lines
  }, [lines, query])

  return (
    <div className="board-log-workbench">
      <SearchField value={query} onChange={setQuery} placeholder="搜索日志关键词" label="搜索日志" />
      {loading ? <div className="board-log-empty">加载中…</div> : filtered.length === 0 ? <div className="board-log-empty">没有匹配的日志。</div> : (
        <pre className="board-log-lines">{filtered.map((line, index) => <span className="board-log-line" key={`${index}-${line}`}><span className="board-log-number">{index + 1}</span>{line}</span>)}</pre>
      )}
    </div>
  )
}
