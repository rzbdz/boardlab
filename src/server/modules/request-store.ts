import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db.ts'
import { BoardError } from '../errors.ts'
import type { ModuleRequest, ModuleRequestStatus } from '../../shared/types.ts'

export type { ModuleRequest, ModuleRequestStatus } from '../../shared/types.ts'
interface RequestRow {
  id: string
  module_id: string
  prompt: string
  choices: string
  status: ModuleRequestStatus
  answer: string | null
  created_at: string
  expires_at: string
  answered_by: string | null
  cancelled_by: string | null
  updated_at: string
}

export const MODULE_REQUEST_LIMITS = {
  maxPendingPerModule: 32,
  /** Ended requests (answered, cancelled, expired) kept per module before the oldest are pruned. */
  maxEndedPerModule: 64,
  maxPromptBytes: 8192,
  maxChoices: 16,
  maxChoiceBytes: 512,
  maxAnswerBytes: 8192,
  minTimeoutMs: 1000,
  defaultTimeoutMs: 5 * 60 * 1000,
  maxTimeoutMs: 24 * 60 * 60 * 1000,
} as const

const asRequest = (row: RequestRow): ModuleRequest => ({
  id: row.id, moduleId: row.module_id, prompt: row.prompt, choices: JSON.parse(row.choices) as string[],
  status: row.status, answer: row.answer, createdAt: row.created_at, expiresAt: row.expires_at,
  answeredBy: row.answered_by, cancelledBy: row.cancelled_by, updatedAt: row.updated_at,
})

export class ModuleRequestStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS module_requests (
        id TEXT PRIMARY KEY,
        module_id TEXT NOT NULL,
        prompt TEXT NOT NULL,
        choices TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        answer TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        answered_by TEXT,
        cancelled_by TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS module_requests_pending ON module_requests(status, expires_at);
      CREATE INDEX IF NOT EXISTS module_requests_owner ON module_requests(module_id, created_at);
    `)
  }

  create(moduleId: string, input: { prompt: string, choices?: string[], timeoutMs?: number }, now = Date.now()): ModuleRequest {
    if (!input.prompt.trim()) throw new BoardError('invalid', '请求提示词不能为空')
    if (Buffer.byteLength(input.prompt) > MODULE_REQUEST_LIMITS.maxPromptBytes) {
      throw new BoardError('invalid', `请求提示词超过大小限制（最多 ${MODULE_REQUEST_LIMITS.maxPromptBytes} 字节）`)
    }
    const choices = input.choices ?? []
    if (choices.length > MODULE_REQUEST_LIMITS.maxChoices) {
      throw new BoardError('invalid', `请求选项过多（最多 ${MODULE_REQUEST_LIMITS.maxChoices} 个）`)
    }
    const seen = new Set<string>()
    for (const choice of choices) {
      if (!choice.trim()) throw new BoardError('invalid', '请求选项不能为空')
      if (Buffer.byteLength(choice) > MODULE_REQUEST_LIMITS.maxChoiceBytes) {
        throw new BoardError('invalid', `请求选项过长（最多 ${MODULE_REQUEST_LIMITS.maxChoiceBytes} 字节）`)
      }
      const key = choice.trim()
      if (seen.has(key)) throw new BoardError('invalid', `请求选项不能重复：${choice}`)
      seen.add(key)
    }
    const timeoutMs = input.timeoutMs ?? MODULE_REQUEST_LIMITS.defaultTimeoutMs
    if (timeoutMs < MODULE_REQUEST_LIMITS.minTimeoutMs || timeoutMs > MODULE_REQUEST_LIMITS.maxTimeoutMs) {
      throw new BoardError('invalid', `请求超时时间需在 ${MODULE_REQUEST_LIMITS.minTimeoutMs / 1000} 秒到 ${MODULE_REQUEST_LIMITS.maxTimeoutMs / 3_600_000} 小时之间`)
    }
    const createdAt = new Date(now).toISOString()
    const expiresAt = new Date(now + timeoutMs).toISOString()
    return transaction(this.db, () => {
      const count = this.db.prepare("SELECT COUNT(*) AS count FROM module_requests WHERE module_id=? AND status='pending'").get(moduleId) as { count: number }
      if (Number(count.count) >= MODULE_REQUEST_LIMITS.maxPendingPerModule) {
        throw new BoardError('invalid', `待回答的模块请求过多（每个模块最多 ${MODULE_REQUEST_LIMITS.maxPendingPerModule} 条）`)
      }
      const request: ModuleRequest = {
        id: randomUUID(), moduleId, prompt: input.prompt, choices, status: 'pending', answer: null,
        createdAt, expiresAt, answeredBy: null, cancelledBy: null, updatedAt: createdAt,
      }
      this.db.prepare(`INSERT INTO module_requests(id,module_id,prompt,choices,status,answer,created_at,expires_at,answered_by,cancelled_by,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(request.id, moduleId, request.prompt, JSON.stringify(choices), request.status, null, createdAt, expiresAt, null, null, createdAt)
      return request
    })
  }

  read(moduleId: string, id: string): ModuleRequest | null {
    const row = this.db.prepare('SELECT * FROM module_requests WHERE id=? AND module_id=?').get(id, moduleId) as unknown as RequestRow | undefined
    return row ? asRequest(row) : null
  }

  pending(): ModuleRequest[] {
    return (this.db.prepare("SELECT * FROM module_requests WHERE status='pending' ORDER BY created_at, id").all() as unknown as RequestRow[]).map(asRequest)
  }

  answer(id: string, answer: string, actor: string, now = Date.now()): ModuleRequest {
    if (!answer.trim()) throw new BoardError('invalid', '回答不能为空')
    if (Buffer.byteLength(answer) > MODULE_REQUEST_LIMITS.maxAnswerBytes) throw new BoardError('invalid', '回答超过长度限制')
    const outcome = transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(id) as unknown as RequestRow | undefined
      if (!row) throw new BoardError('not-found', '请求不存在')
      if (row.status !== 'pending') throw new BoardError('conflict', `请求状态不是待处理：${row.status}`)
      const updatedAt = new Date(now).toISOString()
      if (Date.parse(row.expires_at) <= now) {
        this.db.prepare("UPDATE module_requests SET status='expired', updated_at=? WHERE id=? AND status='pending'").run(updatedAt, id)
        this.prune(row.module_id)
        return { expired: true as const }
      }
      const choices = JSON.parse(row.choices) as string[]
      if (choices.length && !choices.includes(answer)) throw new BoardError('invalid', '回答不在可选项中')
      this.db.prepare("UPDATE module_requests SET status='answered', answer=?, answered_by=?, updated_at=? WHERE id=? AND status='pending'")
        .run(answer, actor, updatedAt, id)
      this.prune(row.module_id)
      return { expired: false as const, request: asRequest(this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(id) as unknown as RequestRow) }
    })
    if (outcome.expired) throw new BoardError('conflict', '请求已过期')
    return outcome.request
  }

  cancel(id: string, moduleId: string, now = Date.now()): ModuleRequest | null {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM module_requests WHERE id=? AND module_id=?').get(id, moduleId) as unknown as RequestRow | undefined
      if (!row) return null
      if (row.status !== 'pending') throw new BoardError('conflict', `请求状态不是待处理：${row.status}`)
      const status = Date.parse(row.expires_at) <= now ? 'expired' : 'cancelled'
      this.db.prepare('UPDATE module_requests SET status=?, cancelled_by=?, updated_at=? WHERE id=? AND status=\'pending\'')
        .run(status, status === 'cancelled' ? moduleId : null, new Date(now).toISOString(), id)
      this.prune(moduleId)
      return asRequest(this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(id) as unknown as RequestRow)
    })
  }

  cancelByUser(id: string, actor: string, now = Date.now()): ModuleRequest {
    const outcome = transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(id) as unknown as RequestRow | undefined
      if (!row) throw new BoardError('not-found', '请求不存在')
      if (row.status !== 'pending') throw new BoardError('conflict', `请求状态不是待处理：${row.status}`)
      const updatedAt = new Date(now).toISOString()
      if (Date.parse(row.expires_at) <= now) {
        this.db.prepare("UPDATE module_requests SET status='expired', updated_at=? WHERE id=? AND status='pending'").run(updatedAt, id)
        this.prune(row.module_id)
        return { expired: true as const }
      }
      this.db.prepare("UPDATE module_requests SET status='cancelled', cancelled_by=?, updated_at=? WHERE id=? AND status='pending'")
        .run(actor, updatedAt, id)
      this.prune(row.module_id)
      return { expired: false as const, request: asRequest(this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(id) as unknown as RequestRow) }
    })
    if (outcome.expired) throw new BoardError('conflict', '请求已过期')
    return outcome.request
  }

  expire(now = Date.now()): ModuleRequest[] {
    return transaction(this.db, () => {
      const at = new Date(now).toISOString()
      const rows = this.db.prepare("SELECT id, module_id FROM module_requests WHERE status='pending' AND expires_at<=?").all(at) as Array<{ id: string, module_id: string }>
      if (!rows.length) return []
      this.db.prepare("UPDATE module_requests SET status='expired', updated_at=? WHERE status='pending' AND expires_at<=?").run(at, at)
      for (const moduleId of new Set(rows.map(row => row.module_id))) this.prune(moduleId)
      return rows.map(row => asRequest(this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(row.id) as unknown as RequestRow))
    })
  }

  /** Cancels the pending requests of a module, e.g. when it is disabled. */
  cancelPending(moduleId: string, now = Date.now()): ModuleRequest[] {
    return transaction(this.db, () => {
      const at = new Date(now).toISOString()
      const rows = this.db.prepare("SELECT id FROM module_requests WHERE module_id=? AND status='pending'").all(moduleId) as Array<{ id: string }>
      if (!rows.length) return []
      this.db.prepare("UPDATE module_requests SET status='cancelled', cancelled_by=?, updated_at=? WHERE module_id=? AND status='pending'").run(moduleId, at, moduleId)
      this.prune(moduleId)
      return rows.map(row => asRequest(this.db.prepare('SELECT * FROM module_requests WHERE id=?').get(row.id) as unknown as RequestRow))
    })
  }

  /** Deletes every request of an uninstalled module and returns how many rows were removed. */
  deleteModule(moduleId: string): number {
    return transaction(this.db, () => {
      const count = this.db.prepare('SELECT COUNT(*) AS count FROM module_requests WHERE module_id=?').get(moduleId) as { count: number }
      this.db.prepare('DELETE FROM module_requests WHERE module_id=?').run(moduleId)
      return Number(count.count)
    })
  }

  /** Keeps only the newest ended requests for a module so the table stays bounded. */
  private prune(moduleId: string): void {
    this.db.prepare(`DELETE FROM module_requests WHERE module_id=? AND status!='pending' AND id NOT IN (
      SELECT id FROM module_requests WHERE module_id=? AND status!='pending'
      ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT ?
    )`).run(moduleId, moduleId, MODULE_REQUEST_LIMITS.maxEndedPerModule)
  }
}
