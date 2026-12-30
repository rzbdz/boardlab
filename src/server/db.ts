/** boardd's SQLite state store for boards, slots, locks, queue, history, modules and settings. */
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname } from 'node:path'
import { isLegacyHolder, normalizeHolder } from '../shared/holder.ts'

const SCHEMA_VERSION = 9

/** `owner` is the person that agents stored under an old holder prefix worked for: the user running boardd. */
export function openDatabase(file: string, options: { owner?: string } = {}): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  chmodSync(file, 0o600)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > SCHEMA_VERSION) throw new Error('数据库版本高于当前程序，请使用匹配版本。')
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slots (
      slot INTEGER PRIMARY KEY, reset_entity TEXT, fastboot_entity TEXT, device TEXT, confirmed_at TEXT,
      kind TEXT NOT NULL DEFAULT 'ha', label TEXT, reset_script TEXT, fastboot_script TEXT
    );
    CREATE TABLE IF NOT EXISTS boards (
      name TEXT PRIMARY KEY, slot INTEGER UNIQUE, serial TEXT, product TEXT, base_mac TEXT, soc TEXT,
      notes TEXT, source TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'unknown', last_seen_at TEXT, lab TEXT, lab_device TEXT
    );
    CREATE TABLE IF NOT EXISTS chips (
      board TEXT NOT NULL REFERENCES boards(name) ON DELETE CASCADE ON UPDATE CASCADE, die TEXT NOT NULL,
      serial_path TEXT, baud INTEGER NOT NULL DEFAULT 115200, alias TEXT, download_usb_path TEXT,
      usb_id TEXT, last_seen_at TEXT, PRIMARY KEY(board, die)
    );
    CREATE TABLE IF NOT EXISTS leases (
      id TEXT PRIMARY KEY, board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL,
      ended_at TEXT, end_reason TEXT, gate_token TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS lease_held ON leases(board) WHERE status = 'held';
    CREATE TABLE IF NOT EXISTS lease_waiters (
      id TEXT PRIMARY KEY, board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL, queued_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, board TEXT,
      kind TEXT NOT NULL, detail TEXT, ok INTEGER NOT NULL, message TEXT
    );
    CREATE INDEX IF NOT EXISTS action_board ON actions(board, id);
    CREATE TABLE IF NOT EXISTS scans (
      id TEXT PRIMARY KEY, holder TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL,
      started_at TEXT NOT NULL, finished_at TEXT, message TEXT, result TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS scan_steps (
      scan_id TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE, seq INTEGER NOT NULL, at TEXT NOT NULL,
      slot INTEGER, kind TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scan_id, seq)
    );
    CREATE TABLE IF NOT EXISTS scan_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT, scan_id TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
      slot INTEGER, kind TEXT NOT NULL, label TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY, scan_id TEXT NOT NULL, kind TEXT NOT NULL, board TEXT, slot INTEGER,
      summary TEXT NOT NULL, change TEXT NOT NULL, status TEXT NOT NULL
    );
    -- Version 5: every mutating call through the kernel, with an id that is never reused.
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, target TEXT NOT NULL, contract TEXT NOT NULL, method TEXT NOT NULL,
      holder TEXT NOT NULL, status TEXT NOT NULL, exit_code INTEGER, message TEXT, progress TEXT,
      started_at TEXT NOT NULL, finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS run_target ON runs(target, started_at);
    CREATE TABLE IF NOT EXISTS modules (
      id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL DEFAULT '{}',
      source_id TEXT, install_kind TEXT NOT NULL DEFAULT 'legacy', install_path TEXT,
      installed_version TEXT, sha256 TEXT
    );
    CREATE TABLE IF NOT EXISTS module_sources (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, auth_token TEXT,
      builtin INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
      insecure_tls INTEGER NOT NULL DEFAULT 0,
      last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL
    );
    -- Legacy images table removed; firmware is now supplied by out-of-process modules.
    DROP TABLE IF EXISTS images;
  `)
  const addColumn = (table: string, column: string, declaration: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name))
    if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
  }
  // Version 2 gives each lease the token boardd sets as its serial ports' serial-mux input gate.
  addColumn('leases', 'gate_token', 'TEXT')
  // Version 3 adds slots driven by scripts instead of Home Assistant.
  addColumn('slots', 'kind', "TEXT NOT NULL DEFAULT 'ha'")
  addColumn('slots', 'label', 'TEXT')
  addColumn('slots', 'reset_script', 'TEXT')
  addColumn('slots', 'fastboot_script', 'TEXT')
  // Version 4 added boards listed from remote labs (`boards.lab` and `boards.lab_device` are now retired).
  addColumn('boards', 'lab', 'TEXT')
  addColumn('boards', 'lab_device', 'TEXT')
  // Version 6 adds module marketplace metadata (sources, install kind/path/version/checksum).
  addColumn('modules', 'source_id', 'TEXT')
  addColumn('modules', 'install_kind', "TEXT NOT NULL DEFAULT 'legacy'")
  addColumn('modules', 'install_path', 'TEXT')
  addColumn('modules', 'installed_version', 'TEXT')
  addColumn('modules', 'sha256', 'TEXT')
  // Version 7 adds a per-source toggle to skip TLS certificate verification, turned on for the official
  // source while it lived on an internal GitLab; the marketplace turns it off when it moves that source.
  const sourceCols = db.prepare('PRAGMA table_info(module_sources)').all().map(row => String(row.name))
  if (!sourceCols.includes('insecure_tls')) {
    db.exec('ALTER TABLE module_sources ADD COLUMN insecure_tls INTEGER NOT NULL DEFAULT 0')
    db.exec("UPDATE module_sources SET insecure_tls=1 WHERE id='official'")
  }
  // Version 8 retires the remote lab subsystem: remove leftover lab boards, their chips/leases/waiters, and lab.* settings.
  db.exec(`
    DELETE FROM leases WHERE board IN (SELECT name FROM boards WHERE lab IS NOT NULL);
    DELETE FROM lease_waiters WHERE board IN (SELECT name FROM boards WHERE lab IS NOT NULL);
    DELETE FROM chips WHERE board IN (SELECT name FROM boards WHERE lab IS NOT NULL);
    DELETE FROM boards WHERE lab IS NOT NULL;
    DELETE FROM settings WHERE key LIKE 'lab.%';
  `)
  // Version 9 moves slots to a generic module-owned model (`slots.module`, `slots.config`) and retires
  // `slots.reset_entity`, `slots.fastboot_entity`, `slots.kind`, `slots.reset_script`, `slots.fastboot_script`
  // as well as built-in `ha.*` settings and legacy `power-*` module IDs.
  addColumn('slots', 'module', 'TEXT')
  addColumn('slots', 'config', "TEXT NOT NULL DEFAULT '{}'")
  if (version < 9) {
    const parseJsonObj = (raw: unknown): Record<string, unknown> => {
      if (typeof raw !== 'string' || !raw.trim()) return {}
      try {
        const parsed = JSON.parse(raw) as unknown
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
      } catch {
        return {}
      }
    }
    const nonEmptyStr = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

    // 1. Migrate legacy `power-*` module IDs to `control-*`.
    const renamedModules: Array<[string, string]> = [
      ['power-home-assistant', 'control-home-assistant'],
      ['power-custom-slots', 'control-custom-slots'],
    ]
    for (const [oldId, newId] of renamedModules) {
      const oldRow = db.prepare('SELECT * FROM modules WHERE id=?').get(oldId) as Record<string, unknown> | undefined
      if (!oldRow) continue
      const newRow = db.prepare('SELECT * FROM modules WHERE id=?').get(newId) as Record<string, unknown> | undefined
      if (!newRow) {
        db.prepare(`
          INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version, sha256)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          newId,
          Number(oldRow.enabled ?? 1),
          String(oldRow.config ?? '{}'),
          (oldRow.source_id as string | null) ?? null,
          String(oldRow.install_kind ?? 'legacy'),
          (oldRow.install_path as string | null) ?? null,
          (oldRow.installed_version as string | null) ?? null,
          (oldRow.sha256 as string | null) ?? null,
        )
      } else {
        const oldConf = parseJsonObj(oldRow.config)
        const newConf = parseJsonObj(newRow.config)
        const merged: Record<string, unknown> = { ...oldConf }
        for (const [k, v] of Object.entries(newConf)) {
          if (v !== undefined && v !== null && v !== '') merged[k] = v
        }
        db.prepare('UPDATE modules SET config=? WHERE id=?').run(JSON.stringify(merged), newId)
      }
      db.prepare('DELETE FROM modules WHERE id=?').run(oldId)
    }

    // 2. Backfill `slots.module` and `slots.config` from retired per-kind columns.
    const slotRows = db.prepare(
      'SELECT slot, kind, reset_entity, fastboot_entity, reset_script, fastboot_script FROM slots WHERE module IS NULL',
    ).all() as Array<Record<string, unknown>>
    for (const row of slotRows) {
      const isScript = row.kind === 'script'
      const moduleId = isScript ? 'control-custom-slots' : 'control-home-assistant'
      const config: Record<string, string> = {}
      if (isScript) {
        const resetScript = nonEmptyStr(row.reset_script)
        const fastbootScript = nonEmptyStr(row.fastboot_script)
        if (resetScript) config.resetScript = resetScript
        if (fastbootScript) config.fastbootScript = fastbootScript
      } else {
        const resetEntity = nonEmptyStr(row.reset_entity)
        const fastbootEntity = nonEmptyStr(row.fastboot_entity)
        if (resetEntity) config.resetEntity = resetEntity
        if (fastbootEntity) config.fastbootEntity = fastbootEntity
      }
      db.prepare('UPDATE slots SET module=?, config=? WHERE slot=?').run(moduleId, JSON.stringify(config), Number(row.slot))
    }

    // 3. Migrate `ha.url` and `ha.token` from `settings` into `control-home-assistant` module config, then drop `ha.*`.
    const haUrlRow = db.prepare(`SELECT value FROM settings WHERE key='ha.url'`).get() as { value?: unknown } | undefined
    const haTokenRow = db.prepare(`SELECT value FROM settings WHERE key='ha.token'`).get() as { value?: unknown } | undefined
    const haUrl = nonEmptyStr(haUrlRow?.value)
    const haToken = nonEmptyStr(haTokenRow?.value)
    if (haUrl || haToken) {
      const haMod = db.prepare(`SELECT config FROM modules WHERE id='control-home-assistant'`).get() as { config?: unknown } | undefined
      const conf = parseJsonObj(haMod?.config)
      if (haUrl && !nonEmptyStr(conf.url)) conf.url = haUrl
      if (haToken && !nonEmptyStr(conf.token)) conf.token = haToken
      if (haMod) {
        db.prepare(`UPDATE modules SET config=? WHERE id='control-home-assistant'`).run(JSON.stringify(conf))
      } else {
        // Keep the user's HA configuration even when the old database had no
        // module row. The module can consume it when installed later.
        db.prepare(`INSERT INTO modules(id, enabled, config, install_kind) VALUES('control-home-assistant', 1, ?, 'legacy')`)
          .run(JSON.stringify(conf))
      }
    }
    db.exec(`DELETE FROM settings WHERE key LIKE 'ha.%';`)
  }
  // Holders have two kinds (docs/identity.md). Held leases and queue entries stored under an old prefix take the
  // full form, so a client that comes back under its old name, or with its old token, still finds them. Finished
  // leases, history, scans and runs keep what they recorded.
  transaction(db, () => renameLegacyHolders(db, options.owner ?? userInfo().username))
  db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
  return db
}

function renameLegacyHolders(db: DatabaseSync, owner: string) {
  const rename = (holder: string) => {
    if (!isLegacyHolder(holder)) return holder
    try { return normalizeHolder(holder, owner) } catch { return holder }
  }
  for (const row of db.prepare("SELECT id, holder FROM leases WHERE status='held'").all()) {
    const holder = rename(String(row.holder))
    if (holder !== row.holder) db.prepare('UPDATE leases SET holder=? WHERE id=?').run(holder, String(row.id))
  }
  // Two spellings of one holder in one queue become one entry, at the earlier place.
  const queued = new Set<string>()
  for (const row of db.prepare('SELECT id, board, holder FROM lease_waiters ORDER BY board, queued_at, rowid').all()) {
    const holder = rename(String(row.holder))
    const key = `${String(row.board)}\n${holder}`
    if (queued.has(key)) db.prepare('DELETE FROM lease_waiters WHERE id=?').run(String(row.id))
    else if (holder !== row.holder) db.prepare('UPDATE lease_waiters SET holder=? WHERE id=?').run(holder, String(row.id))
    queued.add(key)
  }
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const result = fn(); db.exec('COMMIT'); return result }
  catch (error) { db.exec('ROLLBACK'); throw error }
}
