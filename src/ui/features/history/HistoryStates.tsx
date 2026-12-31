/** The history page's states around the list: loading or failed, nothing to show, stale records, and 加载更多. */
import { Button, EmptyState, Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'

export interface HistoryStatusProps {
  /** Why the first load failed; null while it is still loading. */
  error: string | null
  retrying: boolean
  onRetry: () => void
}

export interface HistoryEmptyProps {
  /** Whether a search or filter hides every record, rather than there being none. */
  filtering: boolean
  /** Clears the search and every filter. */
  onReset: () => void
}

export interface HistoryRecoveryNoticeProps {
  retrying: boolean
  onRetry: () => void
}

export interface HistoryLoadMoreProps {
  loading: boolean
  onLoadMore: () => void
}

function retryButton(retrying: boolean, onRetry: () => void) {
  return (
    <Button disabled={retrying} onClick={onRetry}>
      {retrying ? '加载中…' : '重试'}
    </Button>
  )
}

/** Before the first answer: loading, or why it failed with 重试. */
export const HistoryStatus = overridable('HistoryStatus', function HistoryStatus({ error, retrying, onRetry }: HistoryStatusProps) {
  return (
    <Panel>
      {error ? (
        <div role="alert">
          <EmptyState title="无法加载历史记录" description={error} action={retryButton(retrying, onRetry)} />
        </div>
      ) : <div role="status"><EmptyState description="正在加载历史记录…" /></div>}
    </Panel>
  )
})

export const HistoryEmpty = overridable('HistoryEmpty', function HistoryEmpty({ filtering, onReset }: HistoryEmptyProps) {
  return (
    <Panel>
      <EmptyState
        description={filtering ? '没有匹配的历史记录。' : '还没有历史记录。'}
        action={filtering ? <Button onClick={onReset}>清除筛选</Button> : undefined}
      />
    </Panel>
  )
})

/** Above the records when a reload failed: they are the ones from before. */
export const HistoryRecoveryNotice = overridable('HistoryRecoveryNotice', function HistoryRecoveryNotice({ retrying, onRetry }: HistoryRecoveryNoticeProps) {
  return (
    <div className="hist-recovery">
      <span role="alert">无法刷新历史记录，当前仍显示上次加载的记录。</span>
      {retryButton(retrying, onRetry)}
    </div>
  )
})

export const HistoryLoadMore = overridable('HistoryLoadMore', function HistoryLoadMore({ loading, onLoadMore }: HistoryLoadMoreProps) {
  return (
    <div className="hist-more">
      <Button disabled={loading} onClick={onLoadMore}>
        {loading ? '加载中…' : '加载更多'}
      </Button>
    </div>
  )
})
