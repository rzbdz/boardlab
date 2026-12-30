import type { HistoryResponse } from '../../../shared/types.ts'

export function historyLoadErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return '无法加载历史记录。'
}

export function nextHistoryLimit(limit: number, step = 50): number {
  return limit + step
}

export interface HistoryLoadState {
  data: HistoryResponse | null
  /** The limit `data` was loaded with; 加载更多 asks for one step more. */
  limit: number
  /** Kept until a later request succeeds, so the banner does not flicker on each reload. */
  error: string | null
  loadingMore: boolean
  retrying: boolean
}

export function initialHistoryLoadState(step = 50): HistoryLoadState {
  return { data: null, limit: step, error: null, loadingMore: false, retrying: false }
}

/**
 * Loads the history page without a DOM. Requests are numbered, and an answer is used only
 * when its number is higher than that of the last answer used, so a late older answer never
 * replaces a newer one while a slow server under frequent reloads still updates the page.
 * A new request while 加载更多 is running asks for the larger limit, so the reload carries
 * the load-more instead of losing it; 加载更多 ends once an answer covers that limit.
 */
export class HistoryLoader {
  private state: HistoryLoadState
  private seq = 0
  private lastUsed = 0
  private retrySeq: number | null = null
  private pendingLimit: number | null = null
  private readonly running = new Map<number, number>()
  private disposed = false

  constructor(
    private readonly fetchHistory: (limit: number) => Promise<HistoryResponse>,
    private readonly onChange: (state: HistoryLoadState) => void,
    private readonly step = 50,
  ) {
    this.state = initialHistoryLoadState(step)
  }

  get current(): HistoryLoadState {
    return this.state
  }

  /** Automatic reload, for example after a server event. */
  reload(): void {
    this.request(this.pendingLimit ?? this.state.limit)
  }

  /** Manual retry after an error; the error stays until a later answer succeeds. */
  retry(): void {
    if (this.disposed) return
    this.retrySeq = this.seq + 1
    this.set({ retrying: true })
    this.reload()
  }

  loadMore(): void {
    if (this.disposed || this.pendingLimit !== null) return
    this.pendingLimit = nextHistoryLimit(this.state.limit, this.step)
    this.set({ loadingMore: true })
    this.request(this.pendingLimit)
  }

  dispose(): void {
    this.disposed = true
  }

  private request(limit: number): void {
    if (this.disposed) return
    const seq = ++this.seq
    this.running.set(seq, limit)
    this.fetchHistory(limit).then(
      data => this.answer(seq, () => {
        const patch: Partial<HistoryLoadState> = { data, limit, error: null }
        if (this.pendingLimit !== null && limit >= this.pendingLimit) {
          this.pendingLimit = null
          patch.loadingMore = false
        }
        return patch
      }),
      (error: unknown) => this.answer(seq, () => {
        const patch: Partial<HistoryLoadState> = { error: historyLoadErrorMessage(error) }
        if (limit === this.pendingLimit && !this.newerRunning(seq, limit)) {
          this.pendingLimit = null
          patch.loadingMore = false
        }
        return patch
      }),
    )
  }

  private answer(seq: number, use: () => Partial<HistoryLoadState>): void {
    this.running.delete(seq)
    if (this.disposed || seq <= this.lastUsed) return
    this.lastUsed = seq
    const patch = use()
    if (this.retrySeq !== null && seq >= this.retrySeq) {
      this.retrySeq = null
      patch.retrying = false
    }
    this.set(patch)
  }

  private newerRunning(seq: number, limit: number): boolean {
    for (const [other, otherLimit] of this.running) {
      if (other > seq && otherLimit === limit) return true
    }
    return false
  }

  private set(patch: Partial<HistoryLoadState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    this.onChange(this.state)
  }
}
