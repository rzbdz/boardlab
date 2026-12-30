import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db.ts'

export const MODULE_STATE_CONTRACT = 'module.state@1'
export const MODULE_STATE_LIMITS = {
  maxRecords: 64,
  maxRecordBytes: 64 * 1024,
  maxModuleBytes: 512 * 1024,
} as const

export interface ModuleStateRecord {
  value: unknown | null
  present: boolean
  secret: boolean
}

const KIB = 1024

// Messages name the limit, never the key's value or the stored value: a secret record must not leak through an error.
function keyOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(value)) {
    throw new Error('模块状态的键无效：键以字母或数字开头，只能包含字母、数字和 _ . : / -，最长 128 个字符。')
  }
  return value
}

function encoded(value: unknown): string {
  let text: string
  try { text = JSON.stringify(value) ?? 'null' } catch { throw new Error('模块状态的值无法转换成 JSON：请只保存 JSON 能表示的值。') }
  if (Buffer.byteLength(text) > MODULE_STATE_LIMITS.maxRecordBytes) {
    throw new Error(`模块状态的单条记录超过 ${MODULE_STATE_LIMITS.maxRecordBytes / KIB} KiB 的上限：请把值拆成更小的记录。`)
  }
  return text
}

export class ModuleStateStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS module_state (
        module_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        secret INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(module_id, key)
      );
      CREATE INDEX IF NOT EXISTS module_state_module ON module_state(module_id);
    `)
  }

  /** Reads one record of `moduleId`. A secret record's value is returned too: the only caller is the owning module. */
  get(moduleId: string, key: string): ModuleStateRecord {
    const row = this.db.prepare('SELECT value, secret FROM module_state WHERE module_id=? AND key=?').get(moduleId, keyOf(key)) as { value: string, secret: number } | undefined
    if (!row) return { value: null, present: false, secret: false }
    return { value: JSON.parse(row.value), present: true, secret: row.secret === 1 }
  }

  put(moduleId: string, key: string, value: unknown, secret = false): void {
    const normalizedKey = keyOf(key)
    const text = encoded(value)
    transaction(this.db, () => {
      const rows = this.db.prepare('SELECT key, value FROM module_state WHERE module_id=?').all(moduleId) as Array<{ key: string, value: string }>
      const row = rows.find(item => item.key === normalizedKey)
      const totalBytes = rows.reduce((total, item) => total + Buffer.byteLength(item.value), 0)
      const nextRecords = rows.length + (row ? 0 : 1)
      const nextBytes = totalBytes - (row ? Buffer.byteLength(row.value) : 0) + Buffer.byteLength(text)
      if (nextRecords > MODULE_STATE_LIMITS.maxRecords) {
        throw new Error(`模块状态的记录数超过 ${MODULE_STATE_LIMITS.maxRecords} 条的上限：请先删除不用的记录。`)
      }
      if (nextBytes > MODULE_STATE_LIMITS.maxModuleBytes) {
        throw new Error(`模块状态的总大小超过 ${MODULE_STATE_LIMITS.maxModuleBytes / KIB} KiB 的上限：请先删除不用的记录或缩小记录。`)
      }
      this.db.prepare(`INSERT INTO module_state(module_id, key, value, secret, updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(module_id, key) DO UPDATE SET value=excluded.value, secret=excluded.secret, updated_at=excluded.updated_at`)
        .run(moduleId, normalizedKey, text, secret ? 1 : 0, new Date().toISOString())
    })
  }

  delete(moduleId: string, key: string): boolean {
    return transaction(this.db, () => Number(this.db.prepare('DELETE FROM module_state WHERE module_id=? AND key=?').run(moduleId, keyOf(key)).changes) > 0)
  }

  deleteModule(moduleId: string): number {
    return Number(this.db.prepare('DELETE FROM module_state WHERE module_id=?').run(moduleId).changes)
  }
}
