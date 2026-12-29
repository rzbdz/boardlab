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

function keyOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(value)) {
    throw new Error('module state key is invalid')
  }
  return value
}

function encoded(value: unknown): string {
  let text: string
  try { text = JSON.stringify(value) ?? 'null' } catch { throw new Error('module state value must be JSON') }
  if (Buffer.byteLength(text) > MODULE_STATE_LIMITS.maxRecordBytes) throw new Error('module state value exceeds its record quota')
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

  get(moduleId: string, key: string): ModuleStateRecord {
    const row = this.db.prepare('SELECT value, secret FROM module_state WHERE module_id=? AND key=?').get(moduleId, keyOf(key)) as { value: string, secret: number } | undefined
    if (!row) return { value: null, present: false, secret: false }
    return { value: row.secret ? null : JSON.parse(row.value), present: true, secret: row.secret === 1 }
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
      if (nextRecords > MODULE_STATE_LIMITS.maxRecords) throw new Error('module state record quota exceeded')
      if (nextBytes > MODULE_STATE_LIMITS.maxModuleBytes) throw new Error('module state module quota exceeded')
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
