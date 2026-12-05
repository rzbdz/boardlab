/**
 * One record per mutating call, with an id that is never reused, an exit code, and a signal a caller can abort. A run
 * left `running` by a stopped boardd becomes `interrupted` when the store opens, so no caller waits forever.
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { KernelError } from './errors.ts'

export type RunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
export type FinishedStatus = Exclude<RunStatus, 'running'>

export interface RunRecord {
  id: string
  target: string
  contract: string
  method: string
  holder: string
  status: RunStatus
  exitCode: number | null
  message: string | null
  progress: string | null
  startedAt: string
  finishedAt: string | null
}

export interface RunStart {
  target: string
  contract: string
  method: string
  holder: string
  id?: string
}

const EXIT: Record<RunStatus, number | null> = { running: null, succeeded: 0, failed: 1, cancelled: 4, interrupted: 5 }

export function exitCodeOf(status: RunStatus): number | null {
  return EXIT[status]
}

export class RunStore {
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly db: DatabaseSync) {
    this.db.prepare(`UPDATE runs SET status='interrupted', exit_code=?, finished_at=?, message=? WHERE status='running'`)
      .run(EXIT.interrupted, new Date().toISOString(), 'boardd 重启，运行中断')
  }

  start(input: RunStart): RunRecord {
    const id = input.id ?? randomUUID()
    if (this.db.prepare('SELECT 1 FROM runs WHERE id=?').get(id)) throw new KernelError('conflict', `运行编号 ${id} 已经存在`)
    const startedAt = new Date().toISOString()
    this.db.prepare(`INSERT INTO runs(id, target, contract, method, holder, status, started_at) VALUES(?,?,?,?,?,'running',?)`)
      .run(id, input.target, input.contract, input.method, input.holder, startedAt)
    this.controllers.set(id, new AbortController())
    return { id, target: input.target, contract: input.contract, method: input.method, holder: input.holder, status: 'running', exitCode: null, message: null, progress: null, startedAt, finishedAt: null }
  }

  note(id: string, progress: string): void {
    this.db.prepare(`UPDATE runs SET progress=? WHERE id=? AND status='running'`).run(progress, id)
  }

  /** A finished run never changes again: the update only applies while it is still running. */
  finish(id: string, status: FinishedStatus, message: string | null = null): void {
    this.db.prepare(`UPDATE runs SET status=?, exit_code=?, message=?, finished_at=? WHERE id=? AND status='running'`)
      .run(status, EXIT[status], message, new Date().toISOString(), id)
    this.controllers.delete(id)
  }

  get(id: string): RunRecord | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id=?').get(id)
    return row ? toRecord(row) : null
  }

  list(limit = 100): RunRecord[] {
    return this.db.prepare('SELECT * FROM runs ORDER BY rowid DESC LIMIT ?').all(limit).map(toRecord)
  }

  /** Abort a running run; true only the first time, so a cancel from two callers has one effect. */
  cancel(id: string, by: string): boolean {
    const changes = this.db.prepare(`UPDATE runs SET status='cancelled', exit_code=?, message=?, finished_at=? WHERE id=? AND status='running'`)
      .run(EXIT.cancelled, `被 ${by} 取消`, new Date().toISOString(), id).changes
    const controller = this.controllers.get(id)
    this.controllers.delete(id)
    controller?.abort()
    return changes > 0
  }

  signalOf(id: string): AbortSignal | null {
    return this.controllers.get(id)?.signal ?? null
  }
}

function toRecord(row: Record<string, any>): RunRecord {
  return {
    id: String(row.id),
    target: String(row.target),
    contract: String(row.contract),
    method: String(row.method),
    holder: String(row.holder),
    status: String(row.status) as RunStatus,
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    message: row.message === null || row.message === undefined ? null : String(row.message),
    progress: row.progress === null || row.progress === undefined ? null : String(row.progress),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : String(row.finished_at),
  }
}
