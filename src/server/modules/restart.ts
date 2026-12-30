/**
 * Restarts module processes that must keep running without being called, such as event subscribers.
 * Other modules are started again by their next call and never enter this scheduler.
 */

export interface RestartTimers {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
}

export interface RestartOptions {
  initialDelayMs?: number
  maxDelayMs?: number
  /** A process that stayed up this long counts as healthy, so its next restart waits the initial delay again. */
  stableMs?: number
  timers?: RestartTimers
}

interface RestartEntry {
  /** Set once the module subscribed; kept across crashes so a crash before it subscribes again still restarts it. */
  watched: boolean
  nextDelayMs: number
  startedAt: number | null
  timer: unknown
}

const realTimers: RestartTimers = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimer: handle => clearTimeout(handle as NodeJS.Timeout),
}

export class RestartScheduler {
  private readonly entries = new Map<string, RestartEntry>()
  private readonly initialDelayMs: number
  private readonly maxDelayMs: number
  private readonly stableMs: number
  private readonly timers: RestartTimers
  private closed = false

  constructor(private readonly restart: (id: string) => void, options: RestartOptions = {}) {
    this.initialDelayMs = options.initialDelayMs ?? 1000
    this.maxDelayMs = options.maxDelayMs ?? 60_000
    this.stableMs = options.stableMs ?? 60_000
    this.timers = options.timers ?? realTimers
  }

  private entry(id: string): RestartEntry {
    let entry = this.entries.get(id)
    if (!entry) {
      entry = { watched: false, nextDelayMs: this.initialDelayMs, startedAt: null, timer: null }
      this.entries.set(id, entry)
    }
    return entry
  }

  /** The module's process started, by a restart or by a call; a restart still pending has nothing left to do. */
  started(id: string): void {
    const entry = this.entry(id)
    this.clearTimer(entry)
    entry.startedAt = this.timers.now()
  }

  /** The module needs its process running even when nobody calls it. */
  watch(id: string): void {
    if (!this.closed) this.entry(id).watched = true
  }

  /** The module no longer needs its process running by itself; its start time and next delay stay. */
  unwatch(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.watched = false
    this.clearTimer(entry)
  }

  /** The module's process ended without being stopped. */
  exited(id: string): void {
    const entry = this.entries.get(id)
    if (this.closed || !entry?.watched || entry.timer !== null) return
    if (entry.startedAt !== null && this.timers.now() - entry.startedAt >= this.stableMs) entry.nextDelayMs = this.initialDelayMs
    const delay = entry.nextDelayMs
    entry.nextDelayMs = Math.min(delay * 2, this.maxDelayMs)
    const handle = this.timers.setTimer(() => {
      if (this.closed || this.entries.get(id) !== entry || entry.timer !== handle) return
      entry.timer = null
      this.restart(id)
    }, delay)
    entry.timer = handle
  }

  /** Forget the module: it was disabled, uninstalled, reloaded or got a new provider. */
  cancel(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.clearTimer(entry)
    this.entries.delete(id)
  }

  /** boardd is shutting down: cancel every pending restart and schedule none. */
  close(): void {
    this.closed = true
    for (const id of [...this.entries.keys()]) this.cancel(id)
  }

  private clearTimer(entry: RestartEntry): void {
    if (entry.timer === null) return
    this.timers.clearTimer(entry.timer)
    entry.timer = null
  }
}
