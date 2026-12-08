/**
 * Module Manager: discovers, enables/disables, configures and manages external out-of-process modules.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Registry } from '../../kernel/registry.ts'
import { ProcessProvider } from './process-provider.ts'
import type { ModuleInfo, ModuleManifest } from './types.ts'

export class ModuleManager {
  private readonly modules = new Map<string, { manifest: ModuleManifest, dir: string, provider: ProcessProvider | null }>()
  private readonly enabledSet = new Set<string>()

  constructor(
    private readonly modulesRoot: string,
    private readonly db: DatabaseSync,
    private readonly registry: Registry,
  ) {
    this.initDb()
    this.scanAndLoad()
  }

  private initDb() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS modules (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        config TEXT NOT NULL DEFAULT '{}'
      );
    `)
    const rows = this.db.prepare('SELECT id, enabled FROM modules').all() as Array<{ id: string, enabled: number }>
    for (const r of rows) {
      if (r.enabled === 1) this.enabledSet.add(r.id)
    }
  }

  scanAndLoad(): void {
    if (!existsSync(this.modulesRoot)) return
    const entries = readdirSync(this.modulesRoot)
    for (const entry of entries) {
      const catDir = join(this.modulesRoot, entry)
      if (!statSync(catDir).isDirectory() || entry.startsWith('.')) continue
      // Either category directory (e.g. power/home-assistant) or direct module directory
      const subEntries = readdirSync(catDir)
      if (existsSync(join(catDir, 'manifest.json'))) {
        this.loadModuleDir(catDir)
      } else {
        for (const sub of subEntries) {
          const modDir = join(catDir, sub)
          if (statSync(modDir).isDirectory() && existsSync(join(modDir, 'manifest.json'))) {
            this.loadModuleDir(modDir)
          }
        }
      }
    }
  }

  private loadModuleDir(dir: string): void {
    try {
      const raw = readFileSync(join(dir, 'manifest.json'), 'utf8')
      const manifest = JSON.parse(raw) as ModuleManifest
      if (!manifest.id || !manifest.entry || !manifest.contracts) return

      // Default is enabled if not recorded in DB
      const dbRow = this.db.prepare('SELECT enabled FROM modules WHERE id=?').get(manifest.id) as { enabled: number } | undefined
      const isEnabled = dbRow !== undefined ? dbRow.enabled === 1 : true
      if (dbRow === undefined) {
        this.db.prepare("INSERT INTO modules(id, enabled, config) VALUES(?, 1, '{}')").run(manifest.id)
        this.enabledSet.add(manifest.id)
      } else if (isEnabled) {
        this.enabledSet.add(manifest.id)
      }

      let provider: ProcessProvider | null = null
      if (isEnabled) {
        provider = new ProcessProvider(manifest, dir)
        this.registry.addProvider(provider)
        provider.start()
      }

      this.modules.set(manifest.id, { manifest, dir, provider })
    } catch (err) {
      console.error(`Failed to load module in ${dir}:`, err)
    }
  }

  list(): ModuleInfo[] {
    const list: ModuleInfo[] = []
    for (const [id, item] of this.modules.entries()) {
      const enabled = this.enabledSet.has(id)
      const running = item.provider?.running ?? false
      const pid = item.provider?.pid ?? null
      list.push({
        manifest: item.manifest,
        dir: item.dir,
        enabled,
        running,
        pid,
        status: !enabled ? 'disabled' : running ? 'active' : 'starting',
      })
    }
    return list
  }

  get(id: string): ModuleInfo | null {
    const item = this.modules.get(id)
    if (!item) return null
    const enabled = this.enabledSet.has(id)
    return {
      manifest: item.manifest,
      dir: item.dir,
      enabled,
      running: item.provider?.running ?? false,
      pid: item.provider?.pid ?? null,
      status: !enabled ? 'disabled' : item.provider?.running ? 'active' : 'starting',
    }
  }

  getConfig(id: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT config FROM modules WHERE id=?').get(id) as { config: string } | undefined
    if (!row) return {}
    try {
      return JSON.parse(row.config)
    } catch {
      return {}
    }
  }

  saveConfig(id: string, config: Record<string, unknown>): void {
    const str = JSON.stringify(config)
    this.db.prepare('INSERT INTO modules(id, config, enabled) VALUES(?, ?, 1) ON CONFLICT(id) DO UPDATE SET config=excluded.config')
      .run(id, str)
  }

  toggle(id: string, enable?: boolean): boolean {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    const current = this.enabledSet.has(id)
    const target = enable !== undefined ? enable : !current

    if (target === current) return target

    if (target) {
      this.enabledSet.add(id)
      this.db.prepare('UPDATE modules SET enabled=1 WHERE id=?').run(id)
      if (!item.provider) {
        item.provider = new ProcessProvider(item.manifest, item.dir)
        try {
          this.registry.addProvider(item.provider)
        } catch {
          // Provider might already be registered in kernel
        }
        item.provider.start()
      } else {
        item.provider.start()
      }
    } else {
      this.enabledSet.delete(id)
      this.db.prepare('UPDATE modules SET enabled=0 WHERE id=?').run(id)
      if (item.provider) {
        item.provider.stop()
      }
    }
    return target
  }

  async runAction(id: string, action: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    if (!this.enabledSet.has(id) || !item.provider) throw new Error(`模块 ${id} 未启用`)
    return item.provider.customAction(action, params)
  }

  getProvider(id: string): ProcessProvider | null {
    return this.modules.get(id)?.provider ?? null
  }

  stopAll(): void {
    for (const item of this.modules.values()) {
      item.provider?.stop()
    }
  }
}
