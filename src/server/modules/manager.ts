/**
 * Module Manager: discovers, installs, links, reloads, enables/disables, configures,
 * and manages external out-of-process modules.
 */
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Registry } from '../../kernel/registry.ts'
import { contractFor } from '../../contracts/index.ts'
import { validate } from '../../contracts/schema.ts'
import { compatible } from '../../contracts/version.ts'
import type {
  Board,
  BoardEvent,
  LocalModulePreview,
  MarketModule,
  ModuleSource,
  ModuleUiFileState,
} from '../../shared/types.ts'
import type { ConsoleBackend } from '../console.ts'
import { ConsoleBackendBridge } from './console-bridge.ts'
import { ExternalBoardBridge } from './external-bridge.ts'
import { LEASE_TOKENS_CAPABILITY, LeaseTokenStore } from './lease-tokens.ts'
import { ModuleMarketplace, validateManifest } from './marketplace.ts'
import { ProcessProvider } from './process-provider.ts'
import { ModuleStateStore, MODULE_STATE_CONTRACT } from './state-store.ts'
import { MODULE_EVENTS_CONTRACT, moduleEventEnvelope, parseModuleEventTypes, type ModuleEventType } from './events.ts'
import { RestartScheduler, type RestartOptions } from './restart.ts'
import type { ModuleInfo, ModuleManifest, ModuleMcpTool, ModuleUiAction } from './types.ts'
import { ModuleRequestBroker, MODULE_REQUEST_CONTRACT, type ModuleRequestAudit } from './requests.ts'

/** Exclusive resource groups a module belongs to. At most one enabled module may hold each group. */
export function moduleExclusiveGroups(manifest: Pick<ModuleManifest, 'capabilities' | 'exclusiveGroup'>): string[] {
  const groups = new Set<string>()
  if (manifest.capabilities?.includes('console-backend')) {
    groups.add('console-backend')
  }
  if (typeof manifest.exclusiveGroup === 'string' && manifest.exclusiveGroup.trim()) {
    groups.add(manifest.exclusiveGroup.trim())
  }
  return [...groups]
}

interface ManagedModuleRecord {
  manifest: ModuleManifest
  dir: string
  provider: ProcessProvider | null
  sourceId: string | null
  installKind: 'registry' | 'local-link' | 'local-copy' | 'legacy'
  installPath: string | null
  installedVersion: string | null
  sha256: string | null
}

interface DbModuleRow {
  id: string
  enabled: number
  config: string
  source_id?: string | null
  install_kind?: string | null
  install_path?: string | null
  installed_version?: string | null
  sha256?: string | null
}

export interface ModuleManagerOptions {
  /** Managed state root for installed modules, cache and staging (e.g. ~/.local/state/troy-boards/modules). */
  managedRoot?: string | null
  /** boardd state directory (e.g. ~/.local/state/troy-boards). */
  stateDir?: string | null
  /** boardd Unix socket path so modules can call back into local boardd. */
  socketPath?: string | null
  /** Callback fired whenever an external-board module emits board/lease events. */
  onExternalEvent?: (event: BoardEvent) => void
  /** Callback fired when a console-backend module attaches its IPC bridge (for hot-switch restore). */
  onConsoleBackendReady?: (moduleId: string) => void
  /** Delays and clock for restarting event subscribers whose process ended. */
  restart?: RestartOptions
  /** Callback fired after a module request is answered or cancelled, so the service can record it in history. */
  onRequestAudit?: (event: ModuleRequestAudit) => void
}

export class ModuleManager {
  private readonly modules = new Map<string, ManagedModuleRecord>()
  private readonly bridges = new Map<string, ExternalBoardBridge>()
  private readonly consoleBridges = new Map<string, ConsoleBackendBridge>()
  private readonly dynamicActions = new Map<string, ModuleUiAction[]>()
  private readonly dynamicMcpTools = new Map<string, ModuleMcpTool[]>()
  private readonly eventSubscriptions = new Map<string, Set<ModuleEventType>>()
  private readonly enabledSet = new Set<string>()
  /** Providers being stopped, so that stopAll() also waits for them. */
  private readonly retiring = new Set<ProcessProvider>()
  private readonly restarts: RestartScheduler
  private readonly shaCache = new Map<string, { mtimeMs: number, size: number, sha256: string }>()
  private readonly managedRoot: string | null
  private readonly stateDir: string | null
  private socketPath: string | null
  private readonly onExternalEvent?: (event: BoardEvent) => void
  private readonly onConsoleBackendReady?: (moduleId: string) => void
  private readonly onRequestAudit?: (event: ModuleRequestAudit) => void
  private readonly installedDir: string | null
  readonly marketplace: ModuleMarketplace | null
  readonly state: ModuleStateStore
  private readonly leaseTokens: LeaseTokenStore
  readonly requests: ModuleRequestBroker

  constructor(
    private readonly modulesRoot: string,
    private readonly db: DatabaseSync,
    private readonly registry: Registry,
    options: ModuleManagerOptions = {},
  ) {
    this.managedRoot = options.managedRoot ?? null
    this.stateDir = options.stateDir ?? (options.managedRoot ? dirname(options.managedRoot) : null)
    this.socketPath = options.socketPath ?? null
    this.onExternalEvent = options.onExternalEvent
    this.onConsoleBackendReady = options.onConsoleBackendReady
    this.onRequestAudit = options.onRequestAudit
    this.installedDir = this.managedRoot ? join(this.managedRoot, 'installed') : null
    this.state = new ModuleStateStore(db)
    this.leaseTokens = new LeaseTokenStore(db)
    this.restarts = new RestartScheduler(id => this.restartModule(id), options.restart)
    this.requests = new ModuleRequestBroker(db, {
      notify: (moduleId, request) => {
        this.modules.get(moduleId)?.provider?.notify('$/moduleRequestChanged', { request })
        this.onExternalEvent?.({ type: 'changed', board: null })
      },
      changed: () => this.onExternalEvent?.({ type: 'changed', board: null }),
      audit: event => this.onRequestAudit?.(event),
    })
    if (this.managedRoot && this.installedDir) {
      mkdirSync(this.installedDir, { recursive: true })
      this.marketplace = new ModuleMarketplace(db, this.managedRoot, modulesRoot || null)
    } else {
      this.marketplace = null
    }
    this.initDb()
    this.migrateLegacyModules()
    this.scanAndLoad()
    this.requests.start()
  }

  /** Set or update the boardd Unix socket path after startup and notify running modules. */
  setSocketPath(socketPath: string): void {
    this.socketPath = socketPath
    for (const [id, rec] of this.modules.entries()) {
      if (this.enabledSet.has(id) && rec.provider?.running) {
        rec.provider.notify('$/boarddReady', { socketPath })
      }
    }
  }

  private moduleDataDir(id: string): string | null {
    const base = this.stateDir ?? this.managedRoot
    if (!base) return null
    const dir = join(base, 'module-data', id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  private createProvider(manifest: ModuleManifest, dir: string): ProcessProvider {
    const env: Record<string, string> = {}
    if (this.socketPath) env.BOARDS_SOCKET = this.socketPath
    if (this.stateDir) env.BOARDS_STATE_DIR = this.stateDir
    const dataDir = this.moduleDataDir(manifest.id)
    if (dataDir) env.BOARDS_MODULE_DATA_DIR = dataDir
    env.BOARDS_MODULE_CONFIG = JSON.stringify(this.getConfig(manifest.id))
    const id = manifest.id
    this.restarts.cancel(id)
    const provider: ProcessProvider = new ProcessProvider(manifest, dir, env, {
      onNotification: (method, params) => this.handleModuleNotification(id, method, params),
      onRequest: (method, params) => this.handleModuleRequest(id, method, params, provider),
      onStart: () => { if (this.modules.get(id)?.provider === provider) this.restarts.started(id) },
      onExit: () => {
        if (this.modules.get(id)?.provider !== provider) return
        this.eventSubscriptions.delete(id)
        this.restarts.exited(id)
        this.onExternalEvent?.({ type: 'changed', board: null })
      },
      onRecover: () => { if (this.modules.get(id)?.provider === provider) this.onExternalEvent?.({ type: 'changed', board: null }) },
    })
    return provider
  }

  private restartModule(id: string): void {
    const provider = this.modules.get(id)?.provider
    if (!provider || !this.enabledSet.has(id) || provider.running) return
    provider.start()
  }

  private stopProvider(provider: ProcessProvider): void {
    this.retiring.add(provider)
    void provider.stop().then(() => this.retiring.delete(provider))
  }

  private handleModuleRequest(id: string, method: string, params: Record<string, unknown>, provider: ProcessProvider): unknown {
    const [contract, action] = method.split('/')
    if (contract === MODULE_STATE_CONTRACT) return this.handleModuleStateRequest(id, action ?? '', params)
    if (contract === MODULE_REQUEST_CONTRACT) {
      const rec = this.modules.get(id)
      const allowed = Boolean(rec) && this.enabledSet.has(id) && rec!.manifest.contracts.some(offered => compatible(MODULE_REQUEST_CONTRACT, offered))
      return this.requests.handleModuleRequest(id, action ?? '', params, allowed, holder => provider.hasCallFrom(holder))
    }
    throw new Error(`boardd 不支持模块请求 ${method}：模块只能请求 ${MODULE_STATE_CONTRACT}/get、put 和 delete。`)
  }

  private handleModuleStateRequest(id: string, action: string, params: Record<string, unknown>): unknown {
    const rec = this.modules.get(id)
    if (!rec || !this.enabledSet.has(id) || !rec.manifest.contracts.some(contract => compatible(MODULE_STATE_CONTRACT, contract))) {
      throw new Error(`模块 ${id} 无权使用 ${MODULE_STATE_CONTRACT}：请确认模块已启用，并在 manifest 的 contracts 中声明 ${MODULE_STATE_CONTRACT}。`)
    }
    if (!['get', 'put', 'delete'].includes(action ?? '')) throw new Error(`boardd 不支持模块请求 ${MODULE_STATE_CONTRACT}/${action}：模块只能请求 ${MODULE_STATE_CONTRACT}/get、put 和 delete。`)
    const input = params.input && typeof params.input === 'object' ? params.input as Record<string, unknown> : {}
    const errors = validate(contractFor(MODULE_STATE_CONTRACT).methods[action!]!.input!, input)
    if (errors.length) throw new Error(errors.map(error => `${error.path} ${error.message}`).join('，'))
    if (action === 'get') return this.state.get(id, String(input.key))
    if (action === 'put') {
      this.state.put(id, String(input.key ?? ''), input.value, input.secret === true)
      return { ok: true }
    }
    return { deleted: this.state.delete(id, String(input.key ?? '')) }
  }

  private handleModuleNotification(id: string, method: string, params: Record<string, unknown>): void {
    if (!this.enabledSet.has(id)) return
    if (method === '$/subscribeEvents') {
      const rec = this.modules.get(id)
      if (!rec?.manifest.contracts.some(offered => compatible(MODULE_EVENTS_CONTRACT, offered))) return
      const types: ModuleEventType[] = parseModuleEventTypes(params.types)
      if (types.length) {
        this.eventSubscriptions.set(id, new Set(types))
        this.restarts.watch(id)
      } else {
        this.eventSubscriptions.delete(id)
        this.restarts.unwatch(id)
      }
      rec.provider?.notify('$/moduleEventSubscription', { contract: MODULE_EVENTS_CONTRACT, types })
    } else if (method === '$/ipcReady' && typeof params.ipcSocket === 'string' && params.ipcSocket) {
      this.attachBridge(id, params.ipcSocket)
    } else if (method === '$/uiActions' && Array.isArray(params.actions)) {
      const actions = params.actions
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .filter(a => typeof a.id === 'string' && a.id && typeof a.label === 'string' && a.label)
        .map(a => ({
          id: String(a.id),
          label: String(a.label),
          ...(typeof a.description === 'string' ? { description: a.description } : {}),
          ...(a.danger === true ? { danger: true } : {}),
        }))
      this.dynamicActions.set(id, actions)
      this.onExternalEvent?.({ type: 'changed', board: null })
    } else if (method === '$/mcpTools' && Array.isArray(params.tools)) {
      const tools = params.tools
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .filter(t => typeof t.name === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(t.name) && typeof t.description === 'string' && t.description.trim())
        .map(t => ({
          name: String(t.name),
          description: String(t.description).trim(),
          ...(t.inputSchema && typeof t.inputSchema === 'object' ? { inputSchema: t.inputSchema as Record<string, unknown> } : {}),
          ...(typeof t.readOnlyHint === 'boolean' ? { readOnlyHint: t.readOnlyHint } : {}),
          ...(typeof t.destructiveHint === 'boolean' ? { destructiveHint: t.destructiveHint } : {}),
          ...(typeof t.idempotentHint === 'boolean' ? { idempotentHint: t.idempotentHint } : {}),
          ...(t.requiresLock === true ? { requiresLock: true } : {}),
        }))
      this.dynamicMcpTools.set(id, tools)
      this.onExternalEvent?.({ type: 'changed', board: null })
    }
  }

  publishEvent(event: BoardEvent): void {
    const envelope = moduleEventEnvelope(event)
    for (const [id, types] of this.eventSubscriptions) {
      if (!this.enabledSet.has(id) || !types.has(event.type)) continue
      this.modules.get(id)?.provider?.notifyBestEffort('$/moduleEvent', { ...envelope })
    }
  }

  private attachBridge(id: string, ipcSocket: string): void {
    const rec = this.modules.get(id)
    const caps = rec?.manifest.capabilities ?? []
    if (caps.includes('console-backend')) {
      const existingConsole = this.consoleBridges.get(id)
      if (!existingConsole || existingConsole.socketPath !== ipcSocket) {
        existingConsole?.close()
        const bridge = new ConsoleBackendBridge(id, ipcSocket, event => this.onExternalEvent?.(event))
        this.consoleBridges.set(id, bridge)
        bridge.connect()
        this.onConsoleBackendReady?.(id)
      }
    }
    if (caps.includes('external-boards') || !caps.includes('console-backend')) {
      const existing = this.bridges.get(id)
      if (!existing || existing.socketPath !== ipcSocket) {
        existing?.stop()
        const tokens = caps.includes(LEASE_TOKENS_CAPABILITY) ? this.leaseTokens.forModule(id) : null
        const bridge = new ExternalBoardBridge(id, ipcSocket, event => this.onExternalEvent?.(event), tokens)
        this.bridges.set(id, bridge)
        bridge.start()
      }
    }
  }

  private detachBridge(id: string): void {
    this.eventSubscriptions.delete(id)
    this.dynamicActions.delete(id)
    this.dynamicMcpTools.delete(id)
    const bridge = this.bridges.get(id)
    if (bridge) {
      this.bridges.delete(id)
      bridge.stop()
    }
    const consoleBridge = this.consoleBridges.get(id)
    if (consoleBridge) {
      this.consoleBridges.delete(id)
      consoleBridge.close()
    }
  }

  getBridge(id: string): ExternalBoardBridge | null {
    if (!this.enabledSet.has(id)) return null
    return this.bridges.get(id) ?? null
  }

  getProxyBridge(id: string): { proxyHttp: ExternalBoardBridge['proxyHttp'] } | null {
    if (!this.enabledSet.has(id)) return null
    return this.bridges.get(id) ?? this.consoleBridges.get(id) ?? null
  }

  activeConsoleModule(): ModuleInfo | null {
    for (const [id, rec] of this.modules.entries()) {
      if (this.enabledSet.has(id) && rec.manifest.capabilities?.includes('console-backend')) {
        return this.toInfo(id, rec)
      }
    }
    return null
  }

  activeConsoleBackend(): ConsoleBackend | null {
    for (const [id, rec] of this.modules.entries()) {
      if (this.enabledSet.has(id) && rec.manifest.capabilities?.includes('console-backend')) {
        return this.consoleBridges.get(id) ?? null
      }
    }
    return null
  }

  private hasConflictingEnabledModule(manifest: Pick<ModuleManifest, 'capabilities' | 'exclusiveGroup'>, excludeId: string): boolean {
    const groups = new Set(moduleExclusiveGroups(manifest))
    if (groups.size === 0) return false
    for (const [id, rec] of this.modules.entries()) {
      if (id === excludeId || !this.enabledSet.has(id)) continue
      if (moduleExclusiveGroups(rec.manifest).some(g => groups.has(g))) {
        return true
      }
    }
    return false
  }

  private stopConsoleBackendAndProvider(id: string, provider: ProcessProvider | null): void {
    const prevConsole = this.consoleBridges.get(id)
    this.detachBridge(id)
    this.restarts.cancel(id)
    if (prevConsole && provider) {
      this.retiring.add(provider)
      const stopTimer = setTimeout(() => { this.stopProvider(provider) }, 500)
      stopTimer.unref()
      void prevConsole.stopAll().catch(() => {}).finally(() => {
        clearTimeout(stopTimer)
        this.stopProvider(provider)
      })
    } else if (provider) {
      this.stopProvider(provider)
    }
  }

  private disableConflictingModules(manifest: Pick<ModuleManifest, 'capabilities' | 'exclusiveGroup'>, keepId: string): string[] {
    const groups = new Set(moduleExclusiveGroups(manifest))
    if (groups.size === 0) return []
    const disabled: string[] = []
    for (const [id, rec] of this.modules.entries()) {
      if (id === keepId || !this.enabledSet.has(id)) continue
      if (!moduleExclusiveGroups(rec.manifest).some(g => groups.has(g))) continue
      this.enabledSet.delete(id)
      this.db.prepare('UPDATE modules SET enabled=0 WHERE id=?').run(id)
      this.requests.disableModule(id)
      const provider = rec.provider
      if (provider) this.registry.removeProvider(id)
      this.stopConsoleBackendAndProvider(id, provider)
      disabled.push(id)
    }
    return disabled
  }

  getModuleDir(id: string): string | null {
    const rec = this.modules.get(id)
    return rec ? rec.dir : null
  }

  externalBoards(): Board[] {
    const out: Board[] = []
    for (const [id, bridge] of this.bridges.entries()) {
      if (!this.enabledSet.has(id)) continue
      out.push(...bridge.boards)
    }
    return out
  }

  findExternalBoard(name: string): { board: Board, bridge: ExternalBoardBridge } | null {
    for (const [id, bridge] of this.bridges.entries()) {
      if (!this.enabledSet.has(id)) continue
      const board = bridge.boards.find(b => b.name === name)
      if (board) return { board, bridge }
    }
    return null
  }

  private initDb() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS modules (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        config TEXT NOT NULL DEFAULT '{}',
        source_id TEXT,
        install_kind TEXT NOT NULL DEFAULT 'legacy',
        install_path TEXT,
        installed_version TEXT,
        sha256 TEXT
      );
    `)
    const cols = this.db.prepare('PRAGMA table_info(modules)').all().map(r => String(r.name))
    const ensureCol = (col: string, decl: string) => {
      if (!cols.includes(col)) this.db.exec(`ALTER TABLE modules ADD COLUMN ${col} ${decl}`)
    }
    ensureCol('source_id', 'TEXT')
    ensureCol('install_kind', "TEXT NOT NULL DEFAULT 'legacy'")
    ensureCol('install_path', 'TEXT')
    ensureCol('installed_version', 'TEXT')
    ensureCol('sha256', 'TEXT')

    const rows = this.db.prepare('SELECT id, enabled FROM modules').all() as Array<{ id: string, enabled: number }>
    for (const r of rows) {
      if (r.enabled === 1) this.enabledSet.add(r.id)
    }
  }

  /** On first run with managedRoot, symlink existing legacy modules into installed/ so they can be reloaded or uninstalled cleanly. */
  private migrateLegacyModules(): void {
    if (!this.managedRoot || !this.installedDir || !this.modulesRoot || !existsSync(this.modulesRoot)) return
    const marker = join(this.managedRoot, '.legacy-migrated')
    if (existsSync(marker)) return
    const dirs = this.discoverDirs(this.modulesRoot)
    for (const dir of dirs) {
      try {
        const manifest = validateManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')), dir)
        const linkTarget = join(this.installedDir, manifest.id)
        if (!existsSync(linkTarget)) {
          symlinkSync(resolve(dir), linkTarget, 'dir')
        }
        const existing = this.db.prepare('SELECT id FROM modules WHERE id=?').get(manifest.id)
        if (!existing) {
          this.db.prepare(`
            INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version)
            VALUES(?, 1, '{}', NULL, 'local-link', ?, ?)
          `).run(manifest.id, resolve(dir), manifest.version)
          this.enabledSet.add(manifest.id)
        } else {
          this.db.prepare(`
            UPDATE modules SET install_kind=COALESCE(NULLIF(install_kind, 'legacy'), 'local-link'),
              install_path=COALESCE(install_path, ?), installed_version=COALESCE(installed_version, ?)
            WHERE id=?
          `).run(resolve(dir), manifest.version, manifest.id)
        }
      } catch {
        // skip invalid dirs
      }
    }
    writeFileSync(marker, new Date().toISOString() + '\n')
  }

  private discoverDirs(root: string): string[] {
    if (!root || !existsSync(root)) return []
    const found: string[] = []
    for (const entry of readdirSync(root)) {
      if (entry.startsWith('.') || entry === 'dist' || entry === 'scripts' || entry === 'node_modules') continue
      const full = join(root, entry)
      let st
      try { st = statSync(full) } catch { continue }
      if (!st.isDirectory()) continue
      if (existsSync(join(full, 'manifest.json'))) {
        found.push(full)
      } else {
        for (const sub of readdirSync(full)) {
          if (sub.startsWith('.')) continue
          const modDir = join(full, sub)
          let subSt
          try { subSt = statSync(modDir) } catch { continue }
          if (subSt.isDirectory() && existsSync(join(modDir, 'manifest.json'))) {
            found.push(modDir)
          }
        }
      }
    }
    return found
  }

  scanAndLoad(): void {
    if (this.installedDir && existsSync(this.installedDir)) {
      for (const entry of readdirSync(this.installedDir)) {
        if (entry.startsWith('.')) continue
        const modDir = join(this.installedDir, entry)
        let st
        try { st = statSync(modDir) } catch { continue }
        if (st.isDirectory() && existsSync(join(modDir, 'manifest.json'))) {
          this.loadModuleDir(modDir)
        }
      }
      return
    }
    if (!this.modulesRoot || !existsSync(this.modulesRoot)) return
    for (const dir of this.discoverDirs(this.modulesRoot)) {
      this.loadModuleDir(dir)
    }
  }

  private loadModuleDir(dir: string): ManagedModuleRecord | null {
    try {
      const raw = readFileSync(join(dir, 'manifest.json'), 'utf8')
      const manifest = validateManifest(JSON.parse(raw), dir)

      const dbRow = this.db.prepare('SELECT * FROM modules WHERE id=?').get(manifest.id) as DbModuleRow | undefined
      const rawEnabled = dbRow !== undefined ? dbRow.enabled === 1 : true
      const isEnabled = rawEnabled && !this.hasConflictingEnabledModule(manifest, manifest.id)
      const isSymlink = (() => { try { return lstatSync(dir).isSymbolicLink() } catch { return false } })()
      const defaultKind: ManagedModuleRecord['installKind'] = isSymlink ? 'local-link' : (this.installedDir ? 'registry' : 'legacy')
      const installKind = (dbRow?.install_kind as ManagedModuleRecord['installKind']) || defaultKind
      const installPath = dbRow?.install_path ?? (isSymlink ? realpathSync(dir) : dir)

      if (dbRow === undefined) {
        this.db.prepare(`
          INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version)
          VALUES(?, ?, '{}', NULL, ?, ?, ?)
        `).run(manifest.id, isEnabled ? 1 : 0, installKind, installPath, manifest.version)
      } else if (rawEnabled && !isEnabled) {
        this.db.prepare('UPDATE modules SET enabled=0 WHERE id=?').run(manifest.id)
      }
      if (isEnabled) this.enabledSet.add(manifest.id)
      else this.enabledSet.delete(manifest.id)

      let provider: ProcessProvider | null = null
      if (isEnabled) {
        provider = this.createProvider(manifest, dir)
        this.registry.removeProvider(manifest.id)
        this.registry.addProvider(provider)
      }

      const rec: ManagedModuleRecord = {
        manifest,
        dir,
        provider,
        sourceId: dbRow?.source_id ?? null,
        installKind,
        installPath,
        installedVersion: dbRow?.installed_version ?? manifest.version,
        sha256: dbRow?.sha256 ?? null,
      }
      this.modules.set(manifest.id, rec)
      provider?.start()
      return rec
    } catch (err) {
      console.error(`Failed to load module in ${dir}:`, err)
      return null
    }
  }

  private sha256File(filePath: string): { size: number, sha256: string, mtimeMs: number } | null {
    if (!existsSync(filePath)) return null
    try {
      const st = statSync(filePath)
      if (!st.isFile()) return null
      const cached = this.shaCache.get(filePath)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return { size: st.size, sha256: cached.sha256, mtimeMs: st.mtimeMs }
      }
      const sha256 = createHash('sha256').update(readFileSync(filePath)).digest('hex')
      this.shaCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, sha256 })
      return { size: st.size, sha256, mtimeMs: st.mtimeMs }
    } catch {
      return null
    }
  }

  private buildFileStates(id: string, item: ManagedModuleRecord): ModuleUiFileState[] {
    const decls = item.manifest.ui?.files
    if (!decls?.length) return []
    const conf = this.getConfig(id)
    const customFiles = (conf.__files && typeof conf.__files === 'object') ? conf.__files as Record<string, unknown> : {}
    const customMeta = (conf.__filesMeta && typeof conf.__filesMeta === 'object') ? conf.__filesMeta as Record<string, { filename?: string, updatedAt?: string }> : {}
    return decls.map(decl => {
      const customRaw = customFiles[decl.key]
      const customPath = typeof customRaw === 'string' && customRaw && existsSync(customRaw) ? customRaw : null
      const defaultPath = resolve(item.dir, decl.defaultPath)
      const activePath = customPath ?? defaultPath
      const isCustom = Boolean(customPath)
      const info = this.sha256File(activePath)
      const meta = isCustom ? customMeta[decl.key] : undefined
      return {
        key: decl.key,
        label: decl.label,
        description: decl.description,
        accept: decl.accept,
        maxSizeMb: decl.maxSizeMb,
        isCustom,
        filename: meta?.filename || basename(activePath),
        size: info?.size ?? null,
        sha256: info?.sha256 ?? null,
        updatedAt: meta?.updatedAt ?? (info ? new Date(info.mtimeMs).toISOString() : null),
      }
    })
  }

  resolveFile(id: string, key: string): { path: string, sha256: string, size: number, isCustom: boolean, filename: string } | null {
    const item = this.modules.get(id)
    if (!item || !this.enabledSet.has(id)) return null
    const decl = item.manifest.ui?.files?.find(f => f.key === key)
    if (!decl) return null
    const conf = this.getConfig(id)
    const customFiles = (conf.__files && typeof conf.__files === 'object') ? conf.__files as Record<string, unknown> : {}
    const customMeta = (conf.__filesMeta && typeof conf.__filesMeta === 'object') ? conf.__filesMeta as Record<string, { filename?: string }> : {}
    const customRaw = customFiles[key]
    const customPath = typeof customRaw === 'string' && customRaw && existsSync(customRaw) ? customRaw : null
    const defaultPath = resolve(item.dir, decl.defaultPath)
    const activePath = customPath ?? defaultPath
    const info = this.sha256File(activePath)
    if (!info) return null
    return {
      path: activePath,
      sha256: info.sha256,
      size: info.size,
      isCustom: Boolean(customPath),
      filename: (customPath ? customMeta[key]?.filename : undefined) || basename(activePath),
    }
  }

  uploadFile(id: string, key: string, filename: string, content: Buffer): ModuleUiFileState {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    const decl = item.manifest.ui?.files?.find(f => f.key === key)
    if (!decl) throw new Error(`模块 ${id} 未声明文件项：${key}`)
    if (!content.length) throw new Error('上传的文件不能为空')
    const maxBytes = (decl.maxSizeMb ?? 32) * 1024 * 1024
    if (content.length > maxBytes) throw new Error(`文件超过大小限制（最大 ${decl.maxSizeMb ?? 32} MB）`)
    const safeName = basename(filename.trim() || `${key}.bin`).replace(/[^A-Za-z0-9._-]/g, '_')
    const ext = extname(safeName) || extname(decl.defaultPath) || '.bin'
    if (decl.accept) {
      const allowed = decl.accept.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      if (allowed.length && !allowed.includes(ext.toLowerCase())) {
        throw new Error(`文件格式不支持：${ext}（允许 ${allowed.join(' / ')}）`)
      }
    }
    const uploadsDir = join(item.dir, 'uploads')
    mkdirSync(uploadsDir, { recursive: true })
    const dest = join(uploadsDir, `${key}${ext}`)
    const conf = this.getConfig(id)
    const customFiles = (conf.__files && typeof conf.__files === 'object') ? { ...(conf.__files as Record<string, unknown>) } : {}
    const customMeta = (conf.__filesMeta && typeof conf.__filesMeta === 'object') ? { ...(conf.__filesMeta as Record<string, unknown>) } : {}
    const prevPath = customFiles[key]
    if (typeof prevPath === 'string' && prevPath && prevPath !== dest && prevPath.startsWith(uploadsDir) && existsSync(prevPath)) {
      try { rmSync(prevPath, { force: true }) } catch {}
    }
    writeFileSync(dest, content)
    this.shaCache.delete(dest)
    customFiles[key] = dest
    customMeta[key] = { filename: safeName, updatedAt: new Date().toISOString() }
    this.saveConfig(id, { ...conf, __files: customFiles, __filesMeta: customMeta })
    return this.buildFileStates(id, item).find(f => f.key === key)!
  }

  restoreDefaultFile(id: string, key: string): ModuleUiFileState {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    const decl = item.manifest.ui?.files?.find(f => f.key === key)
    if (!decl) throw new Error(`模块 ${id} 未声明文件项：${key}`)
    const conf = this.getConfig(id)
    const customFiles = (conf.__files && typeof conf.__files === 'object') ? { ...(conf.__files as Record<string, unknown>) } : {}
    const customMeta = (conf.__filesMeta && typeof conf.__filesMeta === 'object') ? { ...(conf.__filesMeta as Record<string, unknown>) } : {}
    const prevPath = customFiles[key]
    const uploadsDir = join(item.dir, 'uploads')
    if (typeof prevPath === 'string' && prevPath && prevPath.startsWith(uploadsDir) && existsSync(prevPath)) {
      try { rmSync(prevPath, { force: true }) } catch {}
      this.shaCache.delete(prevPath)
    }
    delete customFiles[key]
    delete customMeta[key]
    this.saveConfig(id, { ...conf, __files: customFiles, __filesMeta: customMeta })
    return this.buildFileStates(id, item).find(f => f.key === key)!
  }

  private toInfo(id: string, item: ManagedModuleRecord): ModuleInfo {
    const enabled = this.enabledSet.has(id)
    const running = item.provider?.running ?? false
    const pid = item.provider?.pid ?? null
    const files = this.buildFileStates(id, item)
    const failure = enabled && !running ? item.provider?.lastFailure ?? null : null
    return {
      manifest: item.manifest,
      dir: item.installPath ?? item.dir,
      enabled,
      running,
      pid,
      status: !enabled ? 'disabled' : running ? 'active' : failure ? 'error' : 'starting',
      ...(failure ? { error: failure } : {}),
      sourceId: item.sourceId,
      sourceName: this.marketplace?.sourceName(item.sourceId) ?? item.sourceId,
      installKind: item.installKind,
      installedVersion: item.installedVersion ?? item.manifest.version,
      sha256: item.sha256,
      ...(files.length ? { files } : {}),
      ...(this.dynamicActions.has(id) ? { actions: this.dynamicActions.get(id) } : {}),
      ...(enabled && this.getMcpTools(id).length ? { mcpTools: this.getMcpTools(id) } : {}),
    }
  }

  list(): ModuleInfo[] {
    const list: ModuleInfo[] = []
    for (const [id, item] of this.modules.entries()) {
      list.push(this.toInfo(id, item))
    }
    return list.sort((a, b) => a.manifest.category.localeCompare(b.manifest.category) || a.manifest.name.localeCompare(b.manifest.name))
  }

  get(id: string): ModuleInfo | null {
    const item = this.modules.get(id)
    return item ? this.toInfo(id, item) : null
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
    const rec = this.modules.get(id)
    if (rec?.provider?.running) {
      rec.provider.notify('$/configChanged', { config })
    }
  }

  toggle(id: string, enable?: boolean): boolean {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    const current = this.enabledSet.has(id)
    const target = enable !== undefined ? enable : !current

    if (target === current) return target

    if (target) {
      this.disableConflictingModules(item.manifest, id)
      this.enabledSet.add(id)
      this.db.prepare('UPDATE modules SET enabled=1 WHERE id=?').run(id)
      this.eventSubscriptions.delete(id)
      if (item.provider) this.stopProvider(item.provider)
      item.provider = this.createProvider(item.manifest, item.dir)
      this.registry.removeProvider(id)
      this.registry.addProvider(item.provider)
      item.provider.start()
    } else {
      this.enabledSet.delete(id)
      this.db.prepare('UPDATE modules SET enabled=0 WHERE id=?').run(id)
      this.requests.disableModule(id)
      const provider = item.provider
      item.provider = null
      this.registry.removeProvider(id)
      this.stopConsoleBackendAndProvider(id, provider)
    }
    return target
  }

  reload(id: string): ModuleInfo {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    this.detachBridge(id)
    this.restarts.cancel(id)
    if (item.provider) {
      this.stopProvider(item.provider)
      this.registry.removeProvider(id)
      item.provider = null
    }
    const manifest = validateManifest(JSON.parse(readFileSync(join(item.dir, 'manifest.json'), 'utf8')), item.dir)
    item.manifest = manifest
    item.installedVersion = manifest.version
    this.db.prepare('UPDATE modules SET installed_version=? WHERE id=?').run(manifest.version, id)
    if (this.enabledSet.has(id)) {
      this.disableConflictingModules(manifest, id)
      item.provider = this.createProvider(manifest, item.dir)
      this.registry.addProvider(item.provider)
      item.provider.start()
    }
    return this.toInfo(id, item)
  }

  private requireMarketplace(): ModuleMarketplace {
    if (!this.marketplace || !this.installedDir) {
      throw new Error('当前实例未启用受管模块目录，无法使用模块市场或安装功能')
    }
    return this.marketplace
  }

  listSources(): ModuleSource[] {
    return this.requireMarketplace().listSources()
  }

  saveSource(input: { id?: string, name: string, url: string, token?: string | null, enabled?: boolean, insecureTls?: boolean }): ModuleSource {
    return this.requireMarketplace().saveSource(input)
  }

  removeSource(id: string): void {
    this.requireMarketplace().removeSource(id)
  }

  syncSource(id: string) {
    return this.requireMarketplace().syncSource(id)
  }

  syncAllSources() {
    return this.requireMarketplace().syncAllSources()
  }

  listMarket(options: { refresh?: boolean } = {}): Promise<MarketModule[]> {
    return this.requireMarketplace().listMarket(this.list(), options)
  }

  listCachedMarket(): MarketModule[] {
    if (!this.marketplace) return []
    return this.marketplace.listCachedMarket(this.list())
  }

  inspectLocal(localPath: string): LocalModulePreview {
    return this.requireMarketplace().inspectLocal(localPath, new Set(this.modules.keys()))
  }

  private replaceInstalledDir(id: string, prepare: (dest: string) => void): string {
    const dest = join(this.installedDir!, id)
    this.detachBridge(id)
    this.restarts.cancel(id)
    const existing = this.modules.get(id)
    if (existing?.provider) {
      this.stopProvider(existing.provider)
      this.registry.removeProvider(id)
      existing.provider = null
    }
    if (existsSync(dest) || (() => { try { lstatSync(dest); return true } catch { return false } })()) {
      rmSync(dest, { recursive: true, force: true })
    }
    mkdirSync(dirname(dest), { recursive: true })
    prepare(dest)
    return dest
  }

  async installFromSource(moduleId: string, sourceId: string, version?: string): Promise<ModuleInfo> {
    const market = this.requireMarketplace()
    const staged = await market.stageFromSource(moduleId, sourceId, version)
    try {
      const dest = this.replaceInstalledDir(staged.manifest.id, target => {
        cpSync(staged.extractedRoot, target, { recursive: true })
        writeFileSync(join(target, '.install.json'), JSON.stringify({
          sourceId: staged.source.id,
          version: staged.version,
          installKind: 'registry',
          sha256: staged.sha256,
          installedAt: new Date().toISOString(),
        }, null, 2) + '\n')
      })

      const prevConfig = this.getConfig(staged.manifest.id)
      const shouldEnable = !this.hasConflictingEnabledModule(staged.manifest, staged.manifest.id)
      this.db.prepare(`
        INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version, sha256)
        VALUES(?, ?, ?, ?, 'registry', ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          enabled=excluded.enabled,
          source_id=excluded.source_id,
          install_kind=excluded.install_kind,
          install_path=excluded.install_path,
          installed_version=excluded.installed_version,
          sha256=excluded.sha256
      `).run(staged.manifest.id, shouldEnable ? 1 : 0, JSON.stringify(prevConfig), staged.source.id, dest, staged.version, staged.sha256)
      if (shouldEnable) this.enabledSet.add(staged.manifest.id)
      else this.enabledSet.delete(staged.manifest.id)
      const rec = this.loadModuleDir(dest)
      if (!rec) throw new Error(`安装后加载模块 ${staged.manifest.id} 失败`)
      return this.toInfo(staged.manifest.id, rec)
    } finally {
      rmSync(staged.stageDir, { recursive: true, force: true })
    }
  }

  installLocal(localPath: string, mode: 'link' | 'copy' = 'link'): ModuleInfo {
    const market = this.requireMarketplace()
    const absPath = resolve(localPath.trim())
    if (!existsSync(absPath)) throw new Error(`路径不存在：${absPath}`)

    if (mode === 'link') {
      if (!statSync(absPath).isDirectory()) {
        throw new Error('开发链接模式（Link）需要指向本地模块目录，压缩包请使用「本地包导入」模式')
      }
      const manifest = validateManifest(JSON.parse(readFileSync(join(absPath, 'manifest.json'), 'utf8')), absPath)
      const dest = this.replaceInstalledDir(manifest.id, target => {
        symlinkSync(absPath, target, 'dir')
      })
      const prevConfig = this.getConfig(manifest.id)
      const shouldEnable = !this.hasConflictingEnabledModule(manifest, manifest.id)
      this.db.prepare(`
        INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version, sha256)
        VALUES(?, ?, ?, NULL, 'local-link', ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET
          enabled=excluded.enabled,
          source_id=NULL,
          install_kind='local-link',
          install_path=excluded.install_path,
          installed_version=excluded.installed_version,
          sha256=NULL
      `).run(manifest.id, shouldEnable ? 1 : 0, JSON.stringify(prevConfig), absPath, manifest.version)
      if (shouldEnable) this.enabledSet.add(manifest.id)
      else this.enabledSet.delete(manifest.id)
      const rec = this.loadModuleDir(dest)
      if (!rec) throw new Error(`挂载本地模块 ${manifest.id} 失败`)
      return this.toInfo(manifest.id, rec)
    }

    const staged = market.stageFromLocal(absPath)
    try {
      const dest = this.replaceInstalledDir(staged.manifest.id, target => {
        cpSync(staged.extractedRoot, target, { recursive: true })
        writeFileSync(join(target, '.install.json'), JSON.stringify({
          sourceId: null,
          version: staged.manifest.version,
          installKind: 'local-copy',
          sha256: staged.sha256,
          installedAt: new Date().toISOString(),
        }, null, 2) + '\n')
      })
      const prevConfig = this.getConfig(staged.manifest.id)
      const shouldEnable = !this.hasConflictingEnabledModule(staged.manifest, staged.manifest.id)
      this.db.prepare(`
        INSERT INTO modules(id, enabled, config, source_id, install_kind, install_path, installed_version, sha256)
        VALUES(?, ?, ?, NULL, 'local-copy', ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          enabled=excluded.enabled,
          source_id=NULL,
          install_kind='local-copy',
          install_path=excluded.install_path,
          installed_version=excluded.installed_version,
          sha256=excluded.sha256
      `).run(staged.manifest.id, shouldEnable ? 1 : 0, JSON.stringify(prevConfig), dest, staged.manifest.version, staged.sha256)
      if (shouldEnable) this.enabledSet.add(staged.manifest.id)
      else this.enabledSet.delete(staged.manifest.id)
      const rec = this.loadModuleDir(dest)
      if (!rec) throw new Error(`导入本地模块 ${staged.manifest.id} 失败`)
      return this.toInfo(staged.manifest.id, rec)
    } finally {
      rmSync(staged.stageDir, { recursive: true, force: true })
    }
  }

  uninstall(id: string): void {
    this.requireMarketplace()
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    this.detachBridge(id)
    this.restarts.cancel(id)
    if (item.provider) {
      this.stopProvider(item.provider)
      this.registry.removeProvider(id)
      item.provider = null
    }
    this.modules.delete(id)
    this.enabledSet.delete(id)
    this.state.deleteModule(id)
    this.leaseTokens.deleteModule(id)
    this.requests.uninstallModule(id)
    const dest = join(this.installedDir!, id)
    if (existsSync(dest) || (() => { try { lstatSync(dest); return true } catch { return false } })()) {
      // rmSync on a symlink removes only the symlink, preserving the developer's source directory.
      rmSync(dest, { recursive: true, force: true })
    }
    this.db.prepare('DELETE FROM modules WHERE id=?').run(id)
  }

  getMcpTools(id: string): ModuleMcpTool[] {
    const item = this.modules.get(id)
    if (!item) return []
    const byName = new Map<string, ModuleMcpTool>()
    for (const tool of item.manifest.mcp?.tools ?? []) {
      byName.set(tool.name, tool)
    }
    for (const tool of this.dynamicMcpTools.get(id) ?? []) {
      byName.set(tool.name, tool)
    }
    return [...byName.values()]
  }

  listActiveMcpTools(): Array<{ moduleId: string, moduleName: string, fullName: string, tool: ModuleMcpTool }> {
    const result: Array<{ moduleId: string, moduleName: string, fullName: string, tool: ModuleMcpTool }> = []
    for (const [id, item] of this.modules.entries()) {
      if (!this.enabledSet.has(id)) continue
      const safeMod = id.replace(/[^a-zA-Z0-9_]/g, '_')
      for (const tool of this.getMcpTools(id)) {
        const safeTool = tool.name.replace(/[^a-zA-Z0-9_]/g, '_')
        result.push({
          moduleId: id,
          moduleName: item.manifest.name,
          fullName: `mod_${safeMod}_${safeTool}`,
          tool,
        })
      }
    }
    return result.sort((a, b) => a.fullName.localeCompare(b.fullName))
  }

  async invokeMcpTool(
    moduleId: string,
    toolName: string,
    params: {
      arguments: Record<string, unknown>
      caller: { holder: string }
      config: Record<string, unknown>
      lease: { holder: string, purpose: string } | null
    },
    signal?: AbortSignal,
  ): Promise<unknown> {
    const item = this.modules.get(moduleId)
    if (!item) throw new Error(`没有找到模块：${moduleId}`)
    if (!this.enabledSet.has(moduleId) || !item.provider) throw new Error(`模块 ${moduleId} 未启用`)
    return item.provider.callMcpTool(toolName, params, signal)
  }

  /** Accepts only the actions the module declares in `ui.actions` or published with `$/uiActions`. */
  assertAction(id: string, action: string): void {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    const declared = [...(item.manifest.ui?.actions ?? []), ...(this.dynamicActions.get(id) ?? [])]
    if (!declared.some(entry => entry.id === action)) throw new Error(`模块 ${id} 未声明操作：${action}`)
  }

  async runAction(id: string, action: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const item = this.modules.get(id)
    if (!item) throw new Error(`没有找到模块：${id}`)
    this.assertAction(id, action)
    if (!this.enabledSet.has(id) || !item.provider) throw new Error(`模块 ${id} 未启用`)
    return item.provider.customAction(action, params)
  }

  getProvider(id: string): ProcessProvider | null {
    return this.modules.get(id)?.provider ?? null
  }

  /** Stops every module process at once; the promise resolves when all of them have exited. */
  stopAll(): Promise<void> {
    this.restarts.close()
    this.requests.stop()
    for (const id of [...new Set([...this.bridges.keys(), ...this.consoleBridges.keys()])]) {
      this.detachBridge(id)
    }
    const providers = new Set(this.retiring)
    for (const item of this.modules.values()) {
      if (item.provider) providers.add(item.provider)
    }
    return Promise.all([...providers].map(provider => provider.stop())).then(() => {})
  }
}
