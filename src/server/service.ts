/** boardd's authority: inventory, leases, controls and scans. Every hardware action goes through a held lease. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { compareSemver } from '../shared/semver.ts'
import type {
  Action, Board, BoardDetail, BoardEvent, BoardMode, BoardlabUpdateInfo, Chip, FastbootStatus, Firmware, HaDiscovery, HaSettings, LabSettings, Lease,
  LocalModulePreview, LockResult, MarketModule, ModuleConfigState, ModuleInfo, ModuleSource, ModuleSyncSettings, ModuleUiFileState, ModuleUpdateItem,
  Proposal, ProposalKind, Scan, ScanRow, SendResult, Slot, State, TargetDetail, TargetSummary, UpdateChannel, UpdatesSummary, UpgradeResult, Waiter,
} from '../shared/types.ts'
import { transaction } from './db.ts'
import { readFirmware } from './firmware.ts'
import type { HaClient, HaConfig } from './ha.ts'
import { adapterPortName, stageAndContinue, type FastbootRunner, type ScriptRunner, type SerialAdapter, type UsbDevice } from './hardware.ts'
import { Kernel, KernelError, Registry, Router, RunStore, type LeaseClaims } from '../kernel/index.ts'
import { builtinProviders, type ConsoleConfig, type DownloadConfig, type PowerAnswer, type PowerConfig } from './providers/builtin.ts'
import { kernelProviders } from './providers/kernel.ts'
import { DEVICE_PATTERN, deviceFilter, JUMP, type LabConfig, type LabDevice, type LabDriver } from './labs.ts'
import { formatToml, type TomlTable } from './toml.ts'
import { DEFAULT_TIMING, runScan, ScanCancelled, type ScanTiming } from './scan.ts'
import type { MuxSession } from './serial-mux.ts'
import type { DynamicToolAdapter, McpToolDefinition } from './mcp/types.ts'
import { ModuleManager } from './modules/manager.ts'
import { ExternalBridgeError } from './modules/external-bridge.ts'
import { defaultRepoRoot, readBuildInfo, type UpdateCheckResult, type UpdateDriver } from './updates.ts'

export class BoardError extends Error {
  constructor(readonly code: 'not-found' | 'invalid' | 'locked' | 'forbidden' | 'conflict' | 'hardware', message: string) { super(message) }
}

export interface Mux {
  /** `token` is the lease's gate token, so boardd's own input passes the port's serial-mux gate. */
  open(alias: string, token?: string | null): Promise<MuxSession>
  /** Turn the port's input gate on with this token, or off with null; fails on a serial-mux without the gate. */
  gate(alias: string, gate: { token: string, note: string } | null): Promise<void>
  /** Whether a daemon for this alias is running with a serial device bound. */
  online(alias: string): boolean
  stopAll(): Promise<string[]>
  /** Run the adapter's daemon under `alias`, replacing whatever held the port or the name. */
  start(adapter: SerialAdapter, alias: string): Promise<string>
  /** Stop and forget the daemon under `alias`; nothing happens if there is none. */
  stop(alias: string): Promise<void>
}

export interface Hardware {
  usb(): UsbDevice[]
  serialAdapters(): SerialAdapter[]
  fastboot: FastbootRunner
  scripts: ScriptRunner
}

export interface ServiceOptions {
  db: DatabaseSync
  ha: HaClient
  mux: Mux
  hardware: Hardware
  /** Optional BoardLab self-update driver (real git in production, simulated in preview/tests). */
  updateDriver?: UpdateDriver
  /** Enable preview-only Debug UI tab flag on State. */
  previewDebug?: boolean
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  scanTiming?: ScanTiming
  bootTiming?: BootTiming
  /** firmware/: firmware.json and the files it lists. */
  firmwareDir?: string
  /** Managed directory for installed modules, registry caches, and staging. */
  managedModulesDir?: string | null
  /** boardd state directory, passed to modules for isolated module data. */
  stateDir?: string | null
  /** boardd Unix socket path, passed to modules that call back into local boardd. */
  socketPath?: string | null
  /** Remote labs boardd knows how to drive, by id; each is enabled and given access on the page. */
  labs?: Record<string, LabDriver>
  /** Root directory for out-of-process modules, e.g. ~/repo/boardlab-modules */
  modulesDir?: string | null
}

/**
 * A RAM boot hands the port from the boot ROM to FSBL, then to U-Boot: each
 * stage needs time to come up and re-enumerate before the next file goes in.
 * Before that, a Home Assistant fastboot button answers once its key sequence
 * starts, and the board resets about 2 s later; `fastbootSettleMs` waits that out.
 */
export interface BootTiming { firstMs: number, laterMs: number, waitMs: number, pollMs: number, fastbootSettleMs: number }
/** What `boards boot` and `boards stage` take as one of boardd's own firmware files rather than a path. */
const FIRMWARE_NAME = /^[a-z0-9][a-z0-9-]*$/
const BOOT_TIMING: BootTiming = { firstMs: 8_000, laterMs: 3_000, waitMs: 20_000, pollMs: 500, fastbootSettleMs: 6_000 }
/** A kernel FIT is tens of MB. */
const BOOT_STAGE_TIMEOUT_MS = 120_000

const HOLDER = /^(user|claude|dsh|workspace|mcp|agent):[^\s]{1,120}$/
const BOARD_NAME = /^[A-Za-z0-9_.-]{1,64}$/
const SCRIPT_LIMIT = 64 * 1024
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g

export const isHuman = (holder: string) => holder.startsWith('user:')
/** Printable text only: ANSI sequences and control bytes go, so a K3 ROM banner's leading NULs cannot cut stored text short. */
export const stripAnsi = (text: string) => text.replace(ANSI, '').replace(/\r(?!\n)/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const slotKey = (slot: number) => `slot:${slot}`

type Row = Record<string, any>

export class BoardService {
  readonly events = new EventEmitter()
  /** Targets, bindings, runs and the one door into a provider; drivers sit behind it as builtin providers. */
  readonly kernel: Kernel
  private readonly db: DatabaseSync
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly waiting = new Map<string, (result: LockResult) => void>()
  private scanAbort: { id: string, cancelled: boolean } | null = null
  /** Ports whose gate could not be made to follow the lock, by alias. */
  private readonly gateErrors = new Map<string, string>()
  private readonly gateRuns = new Map<string, Promise<void>>()
  /** Serializes console bindings so overlapping restores or proposal applies cannot race on the same alias. */
  private consoleBinding: Promise<unknown> = Promise.resolve()
  /** What each lab board's lab said about it at the last listing, by board name. */
  private readonly labDevices = new Map<string, LabDevice>()
  private readonly modulesDir: string | null
  readonly modulesManager: ModuleManager
  private readonly mux: Mux
  private readonly updateDriver: UpdateDriver | null
  private moduleAutoSyncActive = false
  private moduleAutoSyncTimer: ReturnType<typeof setInterval> | null = null
  private moduleAutoSyncInFlight = false
  private boardlabUpgrading = false

  constructor(private readonly options: ServiceOptions) {
    this.db = options.db
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    this.updateDriver = options.updateDriver ?? null
    const registry = new Registry()
    this.modulesDir = options.modulesDir === undefined ? (process.env.BOARDS_MODULES_DIR ?? null) : options.modulesDir
    this.modulesManager = new ModuleManager(this.modulesDir ?? '', options.db, registry, {
      managedRoot: options.managedModulesDir ?? null,
      stateDir: options.stateDir ?? null,
      socketPath: options.socketPath ?? null,
      onExternalEvent: event => this.emit(event),
      onConsoleBackendReady: () => { void this.handleConsoleBackendReady() },
    })
    const hasInstalledConsoleBackend = () => this.modulesManager.list().some(
      m => Boolean(m.manifest.capabilities?.includes('console-backend')),
    )
    this.mux = {
      open: async (alias, token) => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.open(alias, token)
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) {
          throw new BoardError('invalid', '控制台模块已禁用，请先在「模块」中启用')
        }
        return options.mux.open(alias, token)
      },
      gate: async (alias, gate) => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.gate(alias, gate)
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) return
        return options.mux.gate(alias, gate)
      },
      online: (alias) => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.online(alias)
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) return false
        return options.mux.online(alias)
      },
      start: async (adapter, alias) => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.startAlias(adapter, alias)
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) {
          throw new BoardError('invalid', '控制台模块已禁用，请先在「模块」中启用')
        }
        return options.mux.start(adapter, alias)
      },
      stop: async (alias) => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.stopAlias(alias)
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) return
        return options.mux.stop(alias)
      },
      stopAll: async () => {
        const backend = this.modulesManager.activeConsoleBackend()
        if (backend) return backend.stopAllAliases()
        if (hasInstalledConsoleBackend() && !this.modulesManager.activeConsoleModule()) return []
        return options.mux.stopAll()
      },
    }
    for (const provider of builtinProviders({
      ha: options.ha,
      scripts: options.hardware.scripts,
      fastboot: options.hardware.fastboot,
      usb: () => options.hardware.usb(),
      mux: this.mux,
      sleep: this.sleep,
      fastbootSettleMs: () => (options.bootTiming ?? BOOT_TIMING).fastbootSettleMs,
    })) registry.addProvider(provider)
    for (const provider of kernelProviders(
      { targets: () => registry.targets(), bindings: target => registry.bindings(target) },
      {
        held: target => {
          const lease = this.heldLease(target)
          return lease ? { holder: lease.holder, purpose: lease.purpose } : null
        },
        authorize: (target, caller) => {
          const lease = this.authorize(target, caller)
          return { holder: lease.holder, purpose: lease.purpose }
        },
      },
    )) registry.addProvider(provider)
    const runs = new RunStore(options.db)
    this.kernel = new Kernel(registry, runs, new Router({
      registry,
      runs,
      lease: { authorize: (target, caller) => { const lease = this.authorize(target, caller); return { holder: lease.holder, purpose: lease.purpose } } },
    }))
    this.db.prepare(`UPDATE scans SET status='failed', finished_at=?, message='boardd 重启，扫描中断' WHERE status='running'`).run(this.iso())
    this.syncCustomSlotsModuleConfig()
    this.events.setMaxListeners(100)
  }

  private iso(offset = 0) { return new Date(this.now() + offset).toISOString() }
  private emit(event: BoardEvent) { this.events.emit('event', event) }
  private changed(board: string | null) { this.emit({ type: 'changed', board }) }

  // ---------- reads ----------

  state(you: string): State {
    const slots = this.slots()
    const visibleSlots = new Set(slots.map(slot => slot.slot))
    const proposals = this.db.prepare(`SELECT * FROM proposals WHERE status='pending' ORDER BY slot, rowid`).all()
      .map(toProposal)
      .filter(item => item.slot === null || visibleSlots.has(item.slot))
    return {
      boards: this.boards(), slots, ha: this.haSettings(), labs: this.labSettings(),
      moduleSync: this.moduleSyncSettings(), updates: this.updatesSummary(),
      ...(this.options.previewDebug ? { previewDebug: true } : {}),
      firmware: this.firmware(),
      proposals,
      scan: this.latestScan(), you, now: this.iso(),
    }
  }

  boards(): Board[] {
    const haReady = this.haModuleEnabled()
    const scriptReady = this.customSlotsModuleEnabled()
    const disabledSlots = new Set<number>()
    if (!haReady || !scriptReady) {
      for (const row of this.db.prepare('SELECT slot, kind FROM slots').all()) {
        const kind = row.kind === 'script' ? 'script' : 'ha'
        if ((kind === 'ha' && !haReady) || (kind === 'script' && !scriptReady)) {
          disabledSlots.add(Number(row.slot))
        }
      }
    }
    const lab = new Set(this.db.prepare('SELECT name FROM boards WHERE lab IS NOT NULL').all().map(row => String(row.name)))
    // A lab board's console is the lab's serial reader, so it is usable while the lab has the port open.
    const online = (chip: ReturnType<typeof toChip>) => lab.has(chip.board) ? !!this.labDevices.get(chip.board)?.serialConnected : !!chip.alias && this.mux.online(chip.alias)
    const chips = this.db.prepare('SELECT * FROM chips ORDER BY board, die').all().map(toChip)
      .map(chip => ({ ...chip, online: online(chip), gateError: chip.alias ? this.gateErrors.get(chip.alias) ?? null : null }))
    const leases = new Map(this.db.prepare(`SELECT * FROM leases WHERE status='held'`).all().map(row => [String(row.board), toLease(row)]))
    const waiters = this.db.prepare('SELECT * FROM lease_waiters ORDER BY queued_at').all().map(toWaiter)
    const localBoards: Board[] = this.db.prepare('SELECT * FROM boards ORDER BY slot IS NULL, slot, name').all()
      .filter(row => row.slot === null || !disabledSlots.has(Number(row.slot)))
      .map(row => ({
        name: String(row.name), slot: row.slot === null ? null : Number(row.slot), serial: str(row.serial), product: str(row.product),
        baseMac: str(row.base_mac), soc: str(row.soc), notes: str(row.notes), source: row.source as Board['source'],
        mode: row.mode as BoardMode, lastSeenAt: str(row.last_seen_at),
        chips: chips.filter(chip => chip.board === row.name), lease: leases.get(String(row.name)) ?? null,
        waiters: waiters.filter(waiter => waiter.board === row.name),
        lab: row.lab ? {
          id: String(row.lab), device: String(row.lab_device),
          online: !!this.labDevices.get(String(row.name))?.online, ip: this.labDevices.get(String(row.name))?.ip ?? null,
        } : null,
        remote: null,
      }))
    const takenNames = new Set(localBoards.map(b => b.name))
    const external = this.modulesManager.externalBoards().filter(b => !takenNames.has(b.name))
    return [...localBoards, ...external]
  }

  private externalOf(name: string) {
    if (this.db.prepare('SELECT 1 FROM boards WHERE name=?').get(name)) return null
    return this.modulesManager.findExternalBoard(name)
  }

  private async runExternal<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof BoardError) throw err
      if (err instanceof ExternalBridgeError) throw new BoardError(err.code, err.message)
      throw new BoardError('hardware', (err as Error).message)
    }
  }

  board(name: string): Board {
    const board = this.boards().find(item => item.name === name)
    if (!board) throw new BoardError('not-found', `没有这块板：${name}`)
    return board
  }

  detail(name: string): BoardDetail {
    return {
      board: this.board(name),
      actions: this.db.prepare('SELECT * FROM actions WHERE board=? ORDER BY id DESC LIMIT 100').all(name).map(toAction),
      leases: this.db.prepare('SELECT * FROM leases WHERE board=? ORDER BY started_at DESC LIMIT 50').all(name).map(toLease),
    }
  }

  history(limit = 200): { actions: Action[], leases: Lease[], scans: Scan[], hasMore: boolean } {
    const n = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 1000) : 200
    const leaseRows = this.db.prepare('SELECT * FROM leases ORDER BY started_at DESC LIMIT ?').all(n + 1)
    const hasMoreLeases = leaseRows.length > n
    const leases = leaseRows.slice(0, n).map(toLease)

    const scanCap = Math.min(n, 50)
    const scanRows = this.db.prepare('SELECT id FROM scans ORDER BY started_at DESC LIMIT ?').all(scanCap + 1)
    const hasMoreScans = scanRows.length > scanCap
    const scans = scanRows.slice(0, scanCap).map(row => this.scan(String(row.id)))

    const standaloneRows = this.db.prepare(`
      SELECT a.* FROM actions a
      WHERE a.board IS NULL
         OR a.kind NOT IN ('lock', 'unlock', 'reset', 'fastboot', 'send', 'stage', 'boot', 'steal')
         OR NOT EXISTS (
           SELECT 1 FROM leases l
           WHERE l.board = a.board
             AND a.at >= l.started_at
             AND (l.ended_at IS NULL OR a.at <= l.ended_at)
         )
      ORDER BY a.id DESC
      LIMIT ?
    `).all(n + 1)
    const hasMoreStandalone = standaloneRows.length > n

    const byId = new Map<number, Action>()
    for (const row of standaloneRows.slice(0, n)) {
      const action = toAction(row)
      byId.set(action.id, action)
    }

    const endedStmt = this.db.prepare('SELECT * FROM actions WHERE board=? AND at>=? AND at<=?')
    const openStmt = this.db.prepare('SELECT * FROM actions WHERE board=? AND at>=?')
    for (const lease of leases) {
      const rows = lease.endedAt
        ? endedStmt.all(lease.board, lease.startedAt, lease.endedAt)
        : openStmt.all(lease.board, lease.startedAt)
      for (const row of rows) {
        const action = toAction(row)
        byId.set(action.id, action)
      }
    }

    const actions = [...byId.values()].sort((a, b) => b.id - a.id)
    return {
      actions,
      leases,
      scans,
      hasMore: hasMoreLeases || hasMoreStandalone || hasMoreScans,
    }
  }

  slots(): Slot[] {
    const haReady = this.haModuleEnabled()
    const scriptReady = this.customSlotsModuleEnabled()
    return this.db.prepare('SELECT * FROM slots ORDER BY slot').all()
      .filter(row => {
        const kind = row.kind === 'script' ? 'script' : 'ha'
        return kind === 'script' ? scriptReady : haReady
      })
      .map(row => {
        const kind = row.kind === 'script' ? 'script' : 'ha'
        const resetScript = str(row.reset_script), fastbootScript = str(row.fastboot_script)
        const resetEntity = str(row.reset_entity), fastbootEntity = str(row.fastboot_entity)
        return {
          slot: Number(row.slot), kind, label: str(row.label), resetEntity, fastbootEntity, resetScript, fastbootScript,
          device: str(row.device), confirmedAt: str(row.confirmed_at),
          canReset: kind === 'script' ? !!resetScript : !!resetEntity,
          canFastboot: kind === 'script' ? !!fastbootScript : !!fastbootEntity,
        }
      })
  }

  firmware(): Firmware[] {
    return readFirmware(this.options.firmwareDir)
  }

  private record(actor: string, board: string | null, kind: string, detail: string | null, ok: boolean, message: string | null = null) {
    this.db.prepare('INSERT INTO actions(at, actor, board, kind, detail, ok, message) VALUES(?,?,?,?,?,?,?)')
      .run(this.iso(), actor, board, kind, detail, ok ? 1 : 0, message)
  }

  // ---------- leases ----------

  /** Lease targets are board names, or `slot:N` for a control slot that has no board yet. */
  private assertTarget(target: string) {
    const slot = target.match(/^slot:(\d+)$/)
    if (slot) {
      if (!this.slots().some(item => item.slot === Number(slot[1]))) throw new BoardError('not-found', `没有槽位 ${slot[1]}`)
    } else if (!this.boards().some(item => item.name === target)) throw new BoardError('not-found', `没有这块板：${target}`)
  }

  private heldLease(target: string): (Lease & { tokenHash: string, gateToken: string }) | null {
    const row = this.db.prepare(`SELECT * FROM leases WHERE board=? AND status='held'`).get(target)
    if (!row) return null
    // Leases taken before boardd gated serial ports get their gate token when first needed.
    let gateToken = str(row.gate_token)
    if (!gateToken) {
      gateToken = randomBytes(24).toString('base64url')
      this.db.prepare('UPDATE leases SET gate_token=? WHERE id=?').run(gateToken, row.id)
    }
    return { ...toLease(row), tokenHash: String(row.token_hash), gateToken }
  }

  private grant(target: string, holder: string, purpose: string): { lease: Lease, token: string, gateToken: string } {
    const token = randomBytes(24).toString('base64url')
    const gateToken = randomBytes(24).toString('base64url')
    const lease: Lease = { id: randomUUID(), board: target, holder, purpose, startedAt: this.iso(), status: 'held', endedAt: null, endReason: null }
    this.db.prepare('INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status, gate_token) VALUES(?,?,?,?,?,?,?,?)')
      .run(lease.id, target, holder, purpose, hash(token), lease.startedAt, 'held', gateToken)
    this.record(holder, target, 'lock', purpose, true)
    return { lease, token, gateToken }
  }

  private queue(target: string): Waiter[] {
    return this.db.prepare('SELECT * FROM lease_waiters WHERE board=? ORDER BY queued_at, rowid').all(target).map(toWaiter)
  }

  /**
   * Take a board's lock. Locks have no time limit: they last until released or stolen.
   * A busy board can be queued for (`queue: 'join'`), or waited on until granted (`queue: 'wait'`, leaving the queue if
   * the caller goes away). The queue is first come, first served and survives restarts; asking again while holding the
   * lock re-issues its token.
   */
  async lock(target: string, holder: string, purpose: string, options: { queue?: 'none' | 'join' | 'wait', signal?: AbortSignal } = {}): Promise<LockResult> {
    if (!HOLDER.test(holder)) throw new BoardError('invalid', `持有人格式不对：${holder}`)
    if (!purpose.trim()) throw new BoardError('invalid', '请写明用途')
    const mode = options.queue ?? 'none'
    const ext = this.externalOf(target)
    if (ext) {
      const res = await this.runExternal(() => ext.bridge.lock(target, holder, purpose, mode, options.signal))
      this.record(holder, target, res.queued ? 'queue' : 'lock', purpose, true, res.queued ? `第 ${res.queued.position} 位` : null)
      this.changed(target)
      return res
    }
    const result = transaction(this.db, (): LockResult | { waiter: string } => {
      this.assertTarget(target)
      const held = this.heldLease(target)
      if (held?.holder === holder) {
        const token = randomBytes(24).toString('base64url')
        this.db.prepare('UPDATE leases SET token_hash=? WHERE id=?').run(hash(token), held.id)
        const { tokenHash: _, gateToken, ...lease } = held
        return { lease, token, gateToken, queued: null }
      }
      const queue = this.queue(target)
      if (!held && !queue.length) return { ...this.grant(target, holder, purpose), queued: null }
      if (mode === 'none') {
        throw new BoardError('locked', held ? `${target} 正被 ${held.holder} 使用（${held.purpose}）${queue.length ? `，${queue.length} 人排队` : ''}` : `${target} 有 ${queue.length} 人排队`)
      }
      const mine = queue.find(waiter => waiter.holder === holder)
      if (mine) return mode === 'join' ? { lease: null, token: null, gateToken: null, queued: { position: queue.indexOf(mine) + 1 } } : { waiter: mine.id }
      const id = randomUUID()
      this.db.prepare('INSERT INTO lease_waiters(id, board, holder, purpose, queued_at) VALUES(?,?,?,?,?)').run(id, target, holder, purpose, this.iso())
      this.record(holder, target, 'queue', purpose, true, `第 ${queue.length + 1} 位`)
      return mode === 'join' ? { lease: null, token: null, gateToken: null, queued: { position: queue.length + 1 } } : { waiter: id }
    })
    this.changed(target)
    if (!('waiter' in result)) {
      if (result.lease) void this.syncGates(target)
      return result
    }
    const id = result.waiter
    return new Promise<LockResult>((resolve, reject) => {
      const leave = () => {
        this.waiting.delete(id)
        this.unqueue(target, holder)
        reject(new BoardError('locked', '已停止排队'))
      }
      options.signal?.addEventListener('abort', leave, { once: true })
      this.waiting.set(id, granted => { options.signal?.removeEventListener('abort', leave); resolve(granted) })
      this.promote(target)
    })
  }

  unqueue(target: string, holder: string) {
    const removed = this.db.prepare('DELETE FROM lease_waiters WHERE board=? AND holder=?').run(target, holder).changes
    if (!removed) throw new BoardError('not-found', `你没有在 ${target} 排队`)
    this.record(holder, target, 'unqueue', null, true)
    this.changed(target)
  }

  async unqueueTarget(target: string, holder: string): Promise<void> {
    const ext = this.externalOf(target)
    if (ext) {
      await this.runExternal(() => ext.bridge.unqueue(target, holder))
      this.record(holder, target, 'unqueue', null, true)
      this.changed(target)
      return
    }
    this.unqueue(target, holder)
  }

  /** Hand a free board to the first in its queue. */
  private promote(target: string) {
    const granted = transaction(this.db, () => {
      if (this.heldLease(target)) return null
      const waiter = this.queue(target)[0]
      if (!waiter) return null
      this.db.prepare('DELETE FROM lease_waiters WHERE id=?').run(waiter.id)
      return { id: waiter.id, ...this.grant(target, waiter.holder, waiter.purpose) }
    })
    if (!granted) return
    this.waiting.get(granted.id)?.({ lease: granted.lease, token: granted.token, gateToken: granted.gateToken, queued: null })
    this.waiting.delete(granted.id)
    this.emit({ type: 'lease-granted', board: target, holder: granted.lease.holder })
    this.changed(target)
    void this.syncGates(target)
  }

  /** The caller's held lease. A token proves it; humans may instead be matched by their own holder name. */
  authorize(target: string, caller: { holder: string, token?: string | null }): Lease {
    const held = this.heldLease(target)
    if (!held) throw new BoardError('locked', `请先拿 ${target} 的锁`)
    const ok = caller.token ? hash(caller.token) === held.tokenHash : isHuman(caller.holder) && caller.holder === held.holder
    if (!ok) throw new BoardError('locked', `${target} 正被 ${held.holder} 使用（${held.purpose}）`)
    const { tokenHash: _, gateToken: __, ...lease } = held
    return lease
  }

  unlock(target: string, caller: { holder: string, token?: string | null }, reason = '主动释放'): void {
    const lease = this.authorize(target, caller)
    this.end(lease, 'released', reason)
    this.record(lease.holder, target, 'unlock', reason === '主动释放' ? null : reason, true)
    this.changed(target)
    this.promote(target)
    void this.syncGates(target)
  }

  async unlockTarget(target: string, caller: { holder: string, token?: string | null }, reason?: string): Promise<void> {
    const ext = this.externalOf(target)
    if (ext) {
      await this.runExternal(() => ext.bridge.unlock(target, caller))
      this.record(caller.holder, target, 'unlock', reason ?? null, true)
      this.changed(target)
      return
    }
    this.unlock(target, caller, reason)
  }

  /** People may take a lock from its holder with a recorded reason; the queue keeps its order. */
  steal(target: string, holder: string, reason: string, purpose = '抢锁'): LockResult {
    if (!isHuman(holder)) throw new BoardError('forbidden', '只有人可以抢锁')
    if (!reason.trim()) throw new BoardError('invalid', '抢锁必须写明原因')
    const result = transaction(this.db, () => {
      this.assertTarget(target)
      const held = this.heldLease(target)
      if (held?.holder === holder) throw new BoardError('conflict', '你已经持有这把锁')
      if (held) this.end(held, 'stolen', `${holder}：${reason}`)
      this.db.prepare('DELETE FROM lease_waiters WHERE board=? AND holder=?').run(target, holder)
      this.record(holder, target, 'steal', reason, true, held ? `原持有人 ${held.holder}` : '没有持有人')
      return { previous: held?.holder ?? null, ...this.grant(target, holder, purpose) }
    })
    if (result.previous) this.emit({ type: 'lease-stolen', board: target, from: result.previous, by: holder, reason })
    this.changed(target)
    void this.syncGates(target)
    return { lease: result.lease, token: result.token, gateToken: result.gateToken, queued: null }
  }

  async stealTarget(target: string, holder: string, reason: string, purpose = '抢锁'): Promise<LockResult> {
    if (!isHuman(holder)) throw new BoardError('forbidden', '只有人可以抢锁')
    if (!reason.trim()) throw new BoardError('invalid', '抢锁必须写明原因')
    const ext = this.externalOf(target)
    if (ext) {
      const res = await this.runExternal(() => ext.bridge.steal(target, holder, reason, purpose))
      this.record(holder, target, 'steal', reason, true)
      this.changed(target)
      return res
    }
    return this.steal(target, holder, reason, purpose)
  }

  private end(lease: Pick<Lease, 'id'>, status: Lease['status'], reason: string) {
    this.db.prepare('UPDATE leases SET status=?, ended_at=?, end_reason=? WHERE id=?').run(status, this.iso(), reason, lease.id)
  }

  /**
   * Make a board's serial-mux input gates follow its lock: on with the lease's gate token while it is held, so only the
   * holder (through boardd or `smtty --token`) can type, and off while it is free. Runs queue per board and read the
   * lock when they run, so the latest change wins. Failures are kept per port and shown, never ignored.
   */
  syncGates(board: string): Promise<void> {
    const run = (this.gateRuns.get(board) ?? Promise.resolve()).then(() => this.applyGates(board)).catch(() => {})
    this.gateRuns.set(board, run)
    void run.then(() => { if (this.gateRuns.get(board) === run) this.gateRuns.delete(board) })
    return run
  }

  private async applyGates(name: string) {
    const board = this.boards().find(item => item.name === name)
    if (!board) return
    const held = this.heldLease(name)
    const gate = held ? { token: held.gateToken, note: `${held.holder} 正在使用 ${name}（${held.purpose}）` } : null
    let changed = false
    for (const chip of board.chips) {
      if (!chip.alias || !chip.online) continue
      try {
        await this.mux.gate(chip.alias, gate)
        if (this.gateErrors.delete(chip.alias)) changed = true
      } catch (error) {
        const message = (error as Error).message
        if (this.gateErrors.get(chip.alias) !== message) {
          this.record('boardd', name, 'gate', chip.alias, false, message)
          changed = true
        }
        this.gateErrors.set(chip.alias, message)
      }
    }
    if (changed) this.changed(name)
  }

  // ---------- kernel ----------

  /** What the kernel has recorded: one row per mutating call, newest first. */
  runs(limit = 100) { return this.kernel.runs.list(limit) }

  getRun(id: string) { return this.kernel.runs.get(id) }

  cancelRun(id: string, holder: string): void {
    if (!this.kernel.runs.cancel(id, holder)) throw new BoardError('not-found', `没有正在跑的运行 ${id}`)
  }

  /** Register the pseudo `kernel` target the first time it is used, binding read-only kernel contracts where unbound. */
  private ensureKernelTarget() {
    const registry = this.kernel.registry
    if (!registry.target('kernel')) registry.addTarget({ id: 'kernel', kind: 'host', names: ['kernel'], scope: 'local' })
    if (!registry.bindings('kernel', 'lab.target@1').length) registry.bind('kernel', 'lab.target@1', 'kernel-targets')
    if (!registry.bindings('kernel', 'lab.lease@1').length) registry.bind('kernel', 'lab.lease@1', 'kernel-lease')
  }

  /** Register every board, slot and configured lab boardd knows about, using `ensureTarget` as the single definition. */
  private hydrateTargets() {
    const visibleBoards = this.boards()
    const visibleSlots = this.slots()
    const activeIds = new Set<string>([
      'kernel',
      ...visibleBoards.map(board => board.name),
      ...visibleSlots.map(slot => slotKey(slot.slot)),
      ...Object.keys(this.options.labs ?? {}).map(id => `lab:${id}`),
    ])
    for (const target of this.kernel.registry.targets()) {
      if (!activeIds.has(target.id)) this.kernel.registry.removeTarget(target.id)
    }
    for (const board of visibleBoards) this.ensureTarget(board.name)
    for (const slot of visibleSlots) this.ensureTarget(slotKey(slot.slot))
    for (const id of Object.keys(this.options.labs ?? {})) this.ensureTarget(`lab:${id}`)
  }

  /** Whether `name` refers to a known board, slot or configured lab, so read queries do not fabricate unknown targets. */
  private isKnownTarget(name: string): boolean {
    if (name.startsWith('lab:')) return Boolean(this.options.labs?.[name.slice(4)])
    const slot = name.match(/^slot:(\d+)$/)
    if (slot) return this.slots().some(item => item.slot === Number(slot[1]))
    return this.boards().some(item => item.name === name)
  }

  async targets(): Promise<TargetSummary[]> {
    this.hydrateTargets()
    this.ensureKernelTarget()
    return await this.kernel.router.invoke({
      target: 'kernel', contract: 'lab.target@1', method: 'list', caller: { holder: 'boardd' },
    }) as TargetSummary[]
  }

  async target(name: string): Promise<TargetDetail> {
    if (this.isKnownTarget(name)) this.ensureTarget(name)
    else this.kernel.registry.removeTarget(name)
    this.ensureKernelTarget()
    try {
      return await this.kernel.router.invoke({
        target: 'kernel', contract: 'lab.target@1', method: 'describe', input: { target: name }, caller: { holder: 'boardd' },
      }) as TargetDetail
    } catch (error) {
      if (error instanceof KernelError && error.code === 'not-found') throw new BoardError('not-found', error.message)
      throw error
    }
  }

  async leaseState(board: string): Promise<LeaseClaims | null> {
    this.assertTarget(board)
    this.ensureTarget(board)
    this.ensureKernelTarget()
    return await this.kernel.router.invoke({
      target: 'kernel', contract: 'lab.lease@1', method: 'held', input: { target: board }, caller: { holder: 'boardd' },
    }) as LeaseClaims | null
  }

  private haModule(): ModuleInfo | null {
    return this.modulesManager.get('control-home-assistant') ?? this.modulesManager.get('power-home-assistant')
  }

  haModuleEnabled(): boolean {
    const mod = this.haModule()
    if (mod) return mod.enabled
    return !this.modulesManager.marketplace
  }

  private assertHaModuleEnabled(): void {
    const mod = this.haModule()
    if (mod && !mod.enabled) throw new BoardError('invalid', 'Home Assistant 模块已禁用，请先在「模块」中启用')
    if (!mod && this.modulesManager.marketplace) throw new BoardError('invalid', '未安装 Home Assistant 模块，请先在「模块市场」安装')
  }

  private customSlotsModule(): ModuleInfo | null {
    return this.modulesManager.get('control-custom-slots') ?? this.modulesManager.get('power-custom-slots')
  }

  customSlotsModuleEnabled(): boolean {
    const mod = this.customSlotsModule()
    if (mod) return mod.enabled
    return !this.modulesManager.marketplace
  }

  private assertCustomSlotsModuleEnabled(): void {
    const mod = this.customSlotsModule()
    if (mod && !mod.enabled) throw new BoardError('invalid', '自定义槽位模块已禁用，请先在「模块」中启用')
    if (!mod && this.modulesManager.marketplace) throw new BoardError('invalid', '未安装自定义槽位模块，请先在「模块市场」安装')
  }

  private scanModule(): ModuleInfo | null {
    return this.modulesManager.get('tools-scan')
  }

  scanModuleEnabled(): boolean {
    const mod = this.scanModule()
    return mod ? mod.enabled : !this.modulesManager.marketplace
  }

  private assertScanModuleEnabled(): void {
    const mod = this.scanModule()
    if (mod && !mod.enabled) throw new BoardError('invalid', '一键扫描模块已禁用，请先在「模块」中启用')
    if (!mod && this.modulesManager.marketplace) throw new BoardError('invalid', '未安装一键扫描模块，请先在「模块市场」安装')
  }

  private defaultFirmwareModule(): ModuleInfo | null {
    return this.modulesManager.get('firmware-default')
  }

  /** Register a target the first time it is used, then give it a builtin provider only where nothing is bound. */
  private ensureTarget(target: string) {
    const registry = this.kernel.registry
    if (target.startsWith('lab:')) {
      const id = target.slice(4)
      if (!registry.target(target)) registry.addTarget({ id: target, kind: 'host', names: [target], scope: `lab:${id}`, labels: { lab: id } })
      if (!registry.bindings(target, 'lab.inventory@1').length) registry.bind(target, 'lab.inventory@1', 'lab')
      return
    }
    if (/^slot:\d+$/.test(target)) {
      if (!registry.target(target)) registry.addTarget({ id: target, kind: 'slot', names: [target], scope: 'local' })
      if (!registry.bindings(target, 'lab.power@1').length) registry.bind(target, 'lab.power@1', 'local')
      return
    }
    const ext = this.externalOf(target)
    if (ext) {
      if (!registry.target(target)) {
        registry.addTarget({
          id: target,
          kind: 'board',
          names: [target],
          scope: `remote:${ext.bridge.moduleId}`,
          labels: { module: ext.bridge.moduleId, peer: ext.board.remote?.peerLabel ?? '' },
        })
      }
      return
    }
    const row = this.db.prepare('SELECT lab FROM boards WHERE name=?').get(target)
    if (!row) {
      if (!registry.target(target)) registry.addTarget({ id: target, kind: 'host', names: [target], scope: 'local' })
      return
    }
    const lab = row.lab ? String(row.lab) : null
    if (!registry.target(target)) {
      registry.addTarget({ id: target, kind: 'board', names: [target], scope: lab ? `lab:${lab}` : 'local', labels: lab ? { lab } : {} })
    }
    for (const contract of ['lab.power@1', 'lab.console@1', 'lab.download@1']) {
      if (!registry.bindings(target, contract).length) registry.bind(target, contract, lab ? 'lab' : 'local')
    }
  }

  private invoke<T>(target: string, contract: string, method: string, config: unknown, caller: { holder: string, token?: string | null }, input: Record<string, unknown> = {}): Promise<T> {
    this.ensureTarget(target)
    return this.kernel.router.invoke({ target, contract, method, input, config, caller }) as Promise<T>
  }

  // ---------- controls ----------

  private haConfig(): HaConfig {
    const url = this.setting('ha.url'), token = this.setting('ha.token')
    if (!url || !token) throw new BoardError('invalid', '还没有配置 Home Assistant')
    return { url, token }
  }

  private slotOf(target: string): Slot {
    const match = target.match(/^slot:(\d+)$/)
    const slot = match ? Number(match[1]) : this.board(target).slot
    if (slot === null) throw new BoardError('invalid', `${target} 没有对应的控制槽位`)
    const found = this.slots().find(item => item.slot === slot)
    if (!found) throw new BoardError('not-found', `没有槽位 ${slot}`)
    return found
  }

  /** `settle: false` returns as soon as the power provider answers, for a caller that waits and listens on its own. */
  private async control(target: string, caller: { holder: string, token?: string | null }, kind: 'reset' | 'fastboot', settle = true) {
    const lease = this.authorize(target, caller)
    const board = target.startsWith('slot:') ? null : target
    const lab = board ? this.labOf(board) : null
    let detail: string
    let config: PowerConfig
    if (lab) {
      detail = `${lab.id} ${lab.device}`
      config = { kind: 'lab', labId: lab.id, device: lab.device, driver: lab.driver, lab: lab.config }
    } else {
      const slot = this.slotOf(target)
      if (slot.kind === 'ha') this.assertHaModuleEnabled()
      if (slot.kind === 'script') this.assertCustomSlotsModuleEnabled()
      if (kind === 'fastboot' && !slot.canFastboot) {
        throw new BoardError('invalid', slot.kind === 'script' ? `槽位 ${slot.slot} 只能复位` : `槽位 ${slot.slot} 没有 fastboot 实体`)
      }
      if (kind === 'reset' && !slot.canReset) throw new BoardError('invalid', `槽位 ${slot.slot} 没有复位实体`)
      detail = slot.kind === 'script' ? `槽位 ${slot.slot} 的${kind === 'reset' ? '复位' : ' fastboot '}脚本` : (kind === 'reset' ? slot.resetEntity : slot.fastbootEntity)!
      if (slot.kind === 'script') {
        config = { kind: 'script', slot, board }
      } else {
        const haConf = this.haConfig()
        config = {
          kind: 'ha',
          slot,
          board,
          settle: kind === 'fastboot' && settle,
          ha: () => haConf,
          url: haConf.url,
          token: haConf.token,
          resetEntity: slot.resetEntity,
          fastbootEntity: slot.fastbootEntity,
          settleMs: kind === 'fastboot' && settle ? (this.options.bootTiming ?? BOOT_TIMING).fastbootSettleMs : 0,
        } as PowerConfig
      }
    }
    let message: string | null = null
    try {
      const haMod = this.haModule()
      const customMod = this.customSlotsModule()
      const powerModuleId = !lab && config.kind === 'ha' && haMod?.enabled
        ? haMod.manifest.id
        : !lab && config.kind === 'script' && customMod?.enabled
          ? customMod.manifest.id
          : null
      let answer: PowerAnswer
      if (powerModuleId) {
        // Prefer the external out-of-process module when installed & enabled, keeping kernel run tracking.
        const provider = this.modulesManager.getProvider(powerModuleId)!
        this.ensureTarget(target)
        const prev = this.kernel.registry.bindings(target, 'lab.power@1')
        const hadLocal = prev.some(b => b.provider.id === 'local')
        const hadMod = prev.some(b => b.provider.id === provider.id)
        if (!hadMod) this.kernel.registry.bind(target, 'lab.power@1', provider.id, { prefer: true })
        try {
          answer = await this.invoke<PowerAnswer>(target, 'lab.power@1', kind === 'reset' ? 'reset' : 'enter-download', config, caller)
        } finally {
          if (!hadMod) this.kernel.registry.unbind(target, 'lab.power@1', provider.id)
          if (hadLocal && !this.kernel.registry.bindings(target, 'lab.power@1').length) this.kernel.registry.bind(target, 'lab.power@1', 'local')
        }
      } else {
        answer = await this.invoke<PowerAnswer>(target, 'lab.power@1', kind === 'reset' ? 'reset' : 'enter-download', config, caller)
      }
      message = answer?.message ?? null
      // A lab that tells the download port only once it appears hands it back here.
      if (answer?.downloadUsbPath) this.upsertChip(target, 'die0', { download_usb_path: answer.downloadUsbPath })
    } catch (error) {
      this.record(lease.holder, target, kind, detail, false, (error as Error).message)
      throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
    }
    this.record(lease.holder, target, kind, detail, true, message)
    if (board) this.db.prepare('UPDATE boards SET mode=? WHERE name=?').run(kind === 'reset' ? 'normal' : 'fastboot', board)
    this.changed(target)
  }

  async reset(target: string, caller: { holder: string, token?: string | null }) {
    const ext = this.externalOf(target)
    if (ext) {
      await this.runExternal(() => ext.bridge.reset(target, caller))
      this.record(caller.holder, target, 'reset', `远端 ${ext.board.remote?.peerLabel ?? ext.bridge.moduleId}`, true)
      this.changed(target)
      return
    }
    return this.control(target, caller, 'reset')
  }

  async fastboot(target: string, caller: { holder: string, token?: string | null }) {
    const ext = this.externalOf(target)
    if (ext) {
      await this.runExternal(() => ext.bridge.fastboot(target, caller))
      this.record(caller.holder, target, 'fastboot', `远端 ${ext.board.remote?.peerLabel ?? ext.bridge.moduleId}`, true)
      this.changed(target)
      return
    }
    return this.control(target, caller, 'fastboot')
  }

  async fastbootStatus(board: string, die?: string): Promise<FastbootStatus> {
    const ext = this.externalOf(board)
    if (ext) {
      return this.runExternal(() => ext.bridge.fastbootStatus(board, die))
    }
    const target = this.board(board)
    const chip = die ? target.chips.find(item => item.die === die) : target.chips[0]
    if (!chip) throw new BoardError('not-found', die ? `${board} 没有 ${die}` : `${board} 没有登记芯片`)
    if (!chip.downloadUsbPath) {
      return { board, die: chip.die, present: false, usbPath: null, usbId: null, serial: null, product: null }
    }
    const config = this.downloadConfig(board)
    const status = await this.invoke<{ present: boolean, usbPath: string, usbId: string | null, serial: string | null, product: string | null }>(
      board, 'lab.download@1', 'status', config, { holder: 'boardd' }, { usbPath: chip.downloadUsbPath },
    )
    return { board, die: chip.die, ...status }
  }

  async fastbootCommand(
    board: string,
    caller: { holder: string, token?: string | null },
    input: { die?: string, action: 'erase' | 'reboot' | 'getvar', arg?: string },
  ): Promise<string> {
    const ext = this.externalOf(board)
    if (ext) {
      try {
        const output = await this.runExternal(() => ext.bridge.fastbootCommand(board, caller, input))
        this.record(caller.holder, board, 'fastboot-cmd', `${input.action}${input.arg ? ` ${input.arg}` : ''}`, true)
        return output
      } catch (error) {
        this.record(caller.holder, board, 'fastboot-cmd', `${input.action}${input.arg ? ` ${input.arg}` : ''}`, false, (error as Error).message)
        throw error
      }
    }
    const lease = this.authorize(board, caller)
    const target = this.board(board)
    const chip = input.die ? target.chips.find(item => item.die === input.die) : target.chips[0]
    if (!chip?.downloadUsbPath) throw new BoardError('invalid', `${board} 没有登记下载口`)
    const config = this.downloadConfig(board)
    const detail = `${chip.die}: ${input.action}${input.arg ? ` ${input.arg}` : ''}`
    try {
      const output = await this.invoke<string>(board, 'lab.download@1', 'command', config, caller, {
        usbPath: chip.downloadUsbPath,
        action: input.action,
        ...(input.arg ? { arg: input.arg } : {}),
      })
      this.record(lease.holder, board, 'fastboot-cmd', detail, true)
      if (input.action === 'reboot') {
        this.db.prepare(`UPDATE boards SET mode='normal' WHERE name=?`).run(board)
        this.changed(board)
      }
      return output
    } catch (error) {
      this.record(lease.holder, board, 'fastboot-cmd', detail, false, (error as Error).message)
      throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
    }
  }

  /** Flash a partition on a chip through its fastboot download port. */
  async flash(
    board: string,
    caller: { holder: string, token?: string | null },
    input: { die?: string, partition: string, file: string, reboot?: boolean },
  ): Promise<string> {
    const partition = input.partition.trim()
    if (!/^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,63}$/.test(partition)) {
      throw new BoardError('invalid', `分区名不合法：${input.partition}`)
    }
    const target = this.board(board)
    const resolveLocalFile = (path: string): { path: string, sha256: string, name: string } => {
      if (FIRMWARE_NAME.test(path)) {
        const fw = this.verifiedFirmware(path, target.soc)
        return { path: fw.path, sha256: fw.sha256, name: basename(fw.path) }
      }
      if (!isAbsolute(path)) throw new BoardError('invalid', `镜像文件要用绝对路径或 boardd 自带固件的名字：${path}`)
      let data: Buffer
      try { data = readFileSync(path) } catch { throw new BoardError('invalid', `读不到镜像文件：${path}`) }
      if (!data.length) throw new BoardError('invalid', `镜像文件是空的：${path}`)
      return { path, sha256: createHash('sha256').update(data).digest('hex'), name: basename(path) }
    }
    const resolved = resolveLocalFile(input.file)
    const ext = this.externalOf(board)
    if (ext) {
      try {
        const output = await this.runExternal(() => ext.bridge.flash(board, caller, {
          die: input.die,
          partition,
          file: resolved,
          reboot: input.reboot === true,
        }))
        this.record(caller.holder, board, 'flash', `${partition} ← ${resolved.name} ${resolved.sha256.slice(0, 12)}`, true)
        this.changed(board)
        return output
      } catch (error) {
        this.record(caller.holder, board, 'flash', `${partition} ← ${resolved.name}`, false, (error as Error).message)
        throw error
      }
    }
    const lease = this.authorize(board, caller)
    const chip = input.die ? target.chips.find(item => item.die === input.die) : target.chips[0]
    if (!chip?.downloadUsbPath) throw new BoardError('invalid', `${board} 没有登记下载口`)
    const config = this.downloadConfig(board)
    const detail = `${chip.die}: ${partition} ← ${resolved.name} ${resolved.sha256.slice(0, 12)}`
    try {
      const output = await this.invoke<string>(board, 'lab.download@1', 'flash', config, caller, {
        usbPath: chip.downloadUsbPath,
        partition,
        file: { path: resolved.path, sha256: resolved.sha256 },
        ...(input.reboot ? { reboot: true } : {}),
        timeoutMs: 180_000,
      })
      this.record(lease.holder, board, 'flash', detail, true)
      this.db.prepare(`UPDATE boards SET mode=? WHERE name=?`).run(input.reboot ? 'normal' : 'fastboot', board)
      this.changed(board)
      return `${partition} ← ${resolved.path} sha256 ${resolved.sha256}\n${output}`.trim()
    } catch (error) {
      this.record(lease.holder, board, 'flash', detail, false, (error as Error).message)
      throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
    }
  }

  chip(board: string, die?: string): Chip {
    const target = this.board(board)
    const chips = target.chips
    const chip = die ? chips.find(item => item.die === die) : chips[0]
    if (!chip) throw new BoardError('not-found', die ? `${board} 没有 ${die}` : `${board} 没有登记串口`)
    // A lab's listing can be a minute old, and a board that just restarted can drop out of it for a moment: opening the
    // console asks the lab itself.
    if (target.lab) return chip
    if (!chip.alias) throw new BoardError('invalid', `${board}.${chip.die} 没有登记串口`)
    if (!chip.online) throw new BoardError('invalid', `${board}.${chip.die} 的串口 ${chip.alias} 没有绑定设备，无法使用`)
    return chip
  }

  /** Read-only console stream. Returns the session's history; the caller closes the session when done. */
  async openConsole(board: string, die?: string): Promise<MuxSession> {
    const ext = this.externalOf(board)
    if (ext) return this.runExternal(() => ext.bridge.openConsole(board, die))
    const lab = this.labOf(board)
    if (!lab) {
      const hasConsoleBackend = this.modulesManager.list().some(
        m => Boolean(m.manifest.capabilities?.includes('console-backend')),
      )
      if (hasConsoleBackend && !this.modulesManager.activeConsoleModule()) {
        throw new BoardError('invalid', '控制台模块已禁用，请先在「模块」中启用')
      }
    }
    const chip = this.chip(board, die)
    const config: ConsoleConfig = lab
      ? { kind: 'lab', labId: lab.id, device: lab.device, driver: lab.driver, lab: lab.config }
      : { kind: 'local', alias: chip.alias!, gateToken: null }
    return this.invoke<MuxSession>(board, 'lab.console@1', 'open', config, { holder: 'boardd' }, { history: true })
  }

  async log(board: string, die?: string, lines = 200): Promise<string[]> {
    const ext = this.externalOf(board)
    if (ext) return this.runExternal(() => ext.bridge.log(board, die, lines))
    const session = await this.openConsole(board, die)
    session.close()
    return session.history.slice(-lines)
  }

  /** Send text to a chip's console under the board's lease and optionally wait for a pattern. */
  async send(board: string, caller: { holder: string, token?: string | null }, input: { die?: string, text: string, newline?: boolean, wait?: string, timeoutMs?: number, interactive?: boolean }): Promise<SendResult> {
    const ext = this.externalOf(board)
    if (ext) {
      const res = await this.runExternal(() => ext.bridge.send(board, caller, input))
      if (!input.interactive) {
        this.record(caller.holder, board, 'send', `${input.die ?? 'die0'}: ${input.text.slice(0, 120)}`, true, input.wait ? (res.matched ? '匹配' : '超时') : null)
      }
      return res
    }
    const lease = this.authorize(board, caller)
    const chip = this.chip(board, input.die)
    let pattern: RegExp | null = null
    if (input.wait) {
      try { pattern = new RegExp(input.wait) } catch { throw new BoardError('invalid', `等待模式不是合法正则：${input.wait}`) }
    }
    // A lab's serial reader has no input gate of boardd's; the lease is the only check there.
    const lab = this.labOf(board)
    const config: ConsoleConfig = lab
      ? { kind: 'lab', labId: lab.id, device: lab.device, driver: lab.driver, lab: lab.config }
      : { kind: 'local', alias: chip.alias!, gateToken: this.heldLease(board)?.gateToken ?? null }
    const session = await this.invoke<MuxSession>(board, 'lab.console@1', 'open', config, caller, { history: false })
    let output = ''
    try {
      const matched = await new Promise<boolean>(resolve => {
        const timeoutMs = Math.min(input.timeoutMs ?? (pattern ? 10_000 : 1_000), 300_000)
        const timer = setTimeout(() => resolve(false), timeoutMs)
        session.onOutput(data => {
          output += data.toString('utf8')
          if (pattern?.test(stripAnsi(output))) { clearTimeout(timer); resolve(true) }
        })
        session.onClose(() => { clearTimeout(timer); resolve(false) })
        session.send(input.text + (input.newline === false ? '' : '\n'))
      })
      if (!input.interactive) {
        this.record(lease.holder, board, 'send', `${chip.die}: ${input.text.slice(0, 120)}`, true, pattern ? (matched ? '匹配' : '超时') : null)
      }
      return { output: stripAnsi(output), matched }
    } finally { session.close() }
  }

  /** Load one of boardd's own firmware files into a chip's RAM through its download port. Never flashes. */
  async stage(board: string, caller: { holder: string, token?: string | null }, input: { die?: string, firmware: string }): Promise<string> {
    const ext = this.externalOf(board)
    if (ext) {
      let file: { path: string, sha256: string } | undefined
      try {
        const fw = this.verifiedFirmware(input.firmware, ext.board.soc)
        file = { path: fw.path, sha256: fw.sha256 }
      } catch {
        // Remote host may provide its own named firmware.
      }
      try {
        const output = await this.runExternal(() => ext.bridge.stage(board, caller, { die: input.die, firmware: input.firmware, file }))
        this.record(caller.holder, board, 'stage', `${input.die ?? 'die0'}: ${input.firmware}`, true)
        this.changed(board)
        return output
      } catch (error) {
        this.record(caller.holder, board, 'stage', `${input.die ?? 'die0'}: ${input.firmware}`, false, (error as Error).message)
        throw error
      }
    }
    const lease = this.authorize(board, caller)
    const target = this.board(board)
    const chip = input.die ? target.chips.find(item => item.die === input.die) : target.chips[0]
    if (!chip?.downloadUsbPath) throw new BoardError('invalid', `${board} 没有登记下载口`)
    const image = this.verifiedFirmware(input.firmware, target.soc)
    const config = this.downloadConfig(board)
    try {
      const output = await this.invoke<string>(board, 'lab.download@1', 'stage', config, caller, {
        usbPath: chip.downloadUsbPath,
        file: { path: image.path, sha256: image.sha256 },
      })
      this.record(lease.holder, board, 'stage', `${chip.die}: ${image.purpose} ${image.sha256.slice(0, 12)}`, true)
      this.db.prepare(`UPDATE boards SET mode='unknown' WHERE name=?`).run(board)
      this.changed(board)
      return output
    } catch (error) {
      this.record(lease.holder, board, 'stage', `${chip.die}: ${image.purpose}`, false, (error as Error).message)
      throw new BoardError('hardware', (error as Error).message)
    }
  }

  /**
   * Boot a chip from RAM through its download port: stage each file in order
   * (FSBL, U-Boot/OpenSBI, kernel), waiting for the port to come back between
   * them. Never flashes.
   */
  async boot(board: string, caller: { holder: string, token?: string | null }, input: { die?: string, files: string[] }): Promise<string> {
    const target = this.board(board)
    if (!input.files.length) throw new BoardError('invalid', '要按顺序给出启动文件，例如 fsbl u-boot-opensbi /path/Image.itb')
    let rawFiles = [...input.files]
    // When only a single non-firmware file (e.g. kernel Image.itb) is given and firmware-default is enabled, auto-prepend default fsbl + u-boot-opensbi.
    if (rawFiles.length === 1 && !FIRMWARE_NAME.test(rawFiles[0]!) && this.defaultFirmwareModule()?.enabled) {
      if (this.modulesManager.resolveFile('firmware-default', 'fsbl') && this.modulesManager.resolveFile('firmware-default', 'u-boot-opensbi')) {
        rawFiles = ['fsbl', 'u-boot-opensbi', rawFiles[0]!]
      }
    }
    // A bare name is one of boardd's own firmware files; anything else is a file on this machine.
    const files = rawFiles.map(path => {
      if (FIRMWARE_NAME.test(path)) { const firmware = this.verifiedFirmware(path, target.soc); return { path: firmware.path, sha256: firmware.sha256, name: basename(firmware.path) } }
      if (!isAbsolute(path)) throw new BoardError('invalid', `启动文件要用绝对路径或 boardd 自带固件的名字：${path}`)
      let data: Buffer
      try { data = readFileSync(path) } catch { throw new BoardError('invalid', `读不到启动文件：${path}`) }
      if (!data.length) throw new BoardError('invalid', `启动文件是空的：${path}`)
      return { path, sha256: createHash('sha256').update(data).digest('hex'), name: basename(path) }
    })
    const ext = this.externalOf(board)
    if (ext) {
      try {
        const output = await this.runExternal(() => ext.bridge.boot(board, caller, { die: input.die, files }))
        this.record(caller.holder, board, 'boot', `${input.die ?? 'die0'}: ${files.map(f => f.name).join(' → ')}`, true)
        this.changed(board)
        return output
      } catch (error) {
        this.record(caller.holder, board, 'boot', `${input.die ?? 'die0'}: ${files.map(f => f.name).join(' → ')}`, false, (error as Error).message)
        throw error
      }
    }
    const lease = this.authorize(board, caller)
    const chip = input.die ? target.chips.find(item => item.die === input.die) : target.chips[0]
    if (!chip?.downloadUsbPath) throw new BoardError('invalid', `${board} 没有登记下载口`)
    const timing = this.options.bootTiming ?? BOOT_TIMING
    const config = this.downloadConfig(board)
    const outputs: string[] = []
    for (const [index, file] of files.entries()) {
      const step = `${chip.die}: ${index + 1}/${files.length} ${basename(file.path)} ${file.sha256.slice(0, 12)}`
      try {
        if (index) await this.portBack(board, config, chip.downloadUsbPath, index === 1 ? timing.firstMs : timing.laterMs, timing)
        outputs.push(await this.invoke<string>(board, 'lab.download@1', 'stage', config, caller, {
          usbPath: chip.downloadUsbPath,
          file: { path: file.path, sha256: file.sha256 },
          timeoutMs: BOOT_STAGE_TIMEOUT_MS,
        }))
        this.record(lease.holder, board, 'boot', step, true, file.path)
      } catch (error) {
        this.record(lease.holder, board, 'boot', step, false, (error as Error).message)
        this.db.prepare(`UPDATE boards SET mode='unknown' WHERE name=?`).run(board)
        this.changed(board)
        throw new BoardError('hardware', `第 ${index + 1} 个文件 ${file.path} 没有加载成功：${(error as Error).message}`)
      }
    }
    this.db.prepare(`UPDATE boards SET mode='unknown' WHERE name=?`).run(board)
    this.changed(board)
    return [...files.map((file, index) => `${index + 1}. ${file.path} sha256 ${file.sha256}`), ...outputs].join('\n')
  }

  /** Wait for the stage just started to bring the download port back. */
  private async portBack(board: string, config: DownloadConfig, usbPath: string, settleMs: number, timing: BootTiming): Promise<void> {
    await this.sleep(settleMs)
    for (let waited = 0; ; waited += timing.pollMs) {
      if (await this.invoke<boolean>(board, 'lab.download@1', 'present', config, { holder: 'boardd' }, { usbPath })) return
      if (waited >= timing.waitMs) throw new Error(`下载口 ${usbPath} 在 ${(settleMs + timing.waitMs) / 1000} 秒内没有重新出现，上一个文件可能没有起来；看串口日志`)
      await this.sleep(timing.pollMs)
    }
  }

  private downloadConfig(board: string): DownloadConfig {
    const lab = this.labOf(board)
    return lab
      ? { kind: 'lab', labId: lab.id, device: lab.device, driver: lab.driver, lab: lab.config }
      : { kind: 'local' }
  }

  /** A firmware file by purpose, preferring enabled firmware/scan modules before falling back to firmware.json. */
  private verifiedFirmware(purpose: string, soc: string | null): Firmware {
    if ((purpose === 'fsbl' || purpose === 'u-boot-opensbi') && (!soc || soc === 'k3')) {
      const fromMod = this.modulesManager.resolveFile('firmware-default', purpose)
      if (fromMod) {
        return { soc: soc ?? 'k3', purpose, path: fromMod.path, sha256: fromMod.sha256, note: fromMod.isCustom ? '来自默认引导固件模块（自定义上传）' : '来自默认引导固件模块' }
      }
    }
    if (purpose === 'minor-board-info' && (!soc || soc === 'k3')) {
      const fromScan = this.modulesManager.resolveFile('tools-scan', 'minor-board-info')
      if (fromScan) {
        return { soc: soc ?? 'k3', purpose, path: fromScan.path, sha256: fromScan.sha256, note: fromScan.isCustom ? '来自一键扫描模块（自定义上传）' : '来自一键扫描模块' }
      }
    }
    const matches = this.firmware().filter(item => item.purpose === purpose && (!soc || item.soc === soc))
    if (!matches.length) throw new BoardError('not-found', `boardd 没有自带${soc ? ` ${soc} 的` : ''}固件 ${purpose}（见仓库的 firmware/firmware.json）`)
    if (matches.length > 1) throw new BoardError('invalid', `有多个 SoC 的固件叫 ${purpose}，这块板的 SoC 未知`)
    const image = matches[0]!
    let actual: string
    try { actual = createHash('sha256').update(readFileSync(image.path)).digest('hex') }
    catch { throw new BoardError('invalid', `固件文件不可读：${image.path}`) }
    if (actual !== image.sha256) throw new BoardError('invalid', `固件 ${image.path} 的 sha256 与 firmware.json 不符，拒绝加载`)
    return image
  }

  // ---------- Home Assistant ----------

  private setting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    return row ? String(row.value) : null
  }

  private setSetting(key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key=?').run(key)
    else this.db.prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
  }

  haSettings(): HaSettings {
    const ok = this.setting('ha.verify_ok')
    return {
      url: this.setting('ha.url'), hasToken: !!this.setting('ha.token'), verifiedAt: this.setting('ha.verified_at'),
      verifyOk: ok === null ? null : ok === '1', verifyMessage: this.setting('ha.verify_message'),
    }
  }

  /** Save HA access. The token is write-only: omit it to keep the stored one. */
  async configureHa(actor: string, input: { url: string, token?: string | null }): Promise<HaSettings> {
    let url: URL
    try { url = new URL(input.url) } catch { throw new BoardError('invalid', 'Home Assistant 地址不合法') }
    if (!/^https?:$/.test(url.protocol)) throw new BoardError('invalid', 'Home Assistant 地址须是 http 或 https')
    this.setSetting('ha.url', url.toString().replace(/\/$/, ''))
    if (input.token) this.setSetting('ha.token', input.token.trim())
    this.record(actor, null, 'ha-config', url.origin, true, input.token ? '已更新令牌' : null)
    return this.testHa(actor)
  }

  async testHa(actor: string): Promise<HaSettings> {
    let ok = true, message: string
    try { message = await this.options.ha.verify(this.haConfig()) }
    catch (error) { ok = false; message = (error as Error).message }
    this.setSetting('ha.verified_at', this.iso())
    this.setSetting('ha.verify_ok', ok ? '1' : '0')
    this.setSetting('ha.verify_message', message)
    this.record(actor, null, 'ha-test', null, ok, message)
    if (ok) await this.syncSlots(actor).catch(() => {})
    this.changed(null)
    return this.haSettings()
  }

  /**
   * Keep the slot table in step with Home Assistant. People never pick entities: `board_N_reset` / `board_N_fastboot_mode`
   * entities are grouped into slot N. An empty answer changes nothing, and a slot that vanished from HA is kept while a
   * board still sits in it.
   */
  async syncSlots(actor = 'boardd'): Promise<void> {
    let found: HaDiscovery
    try { found = await this.options.ha.discover(this.haConfig()) }
    catch (error) { throw new BoardError('hardware', (error as Error).message) }
    if (!found.slots.length) return
    const before = JSON.stringify(this.slots().map(slot => [slot.slot, slot.resetEntity, slot.fastbootEntity]))
    transaction(this.db, () => {
      for (const slot of found.slots) {
        // A script slot keeps its number even if the controller later offers the same one.
        this.db.prepare(`INSERT INTO slots(slot, reset_entity, fastboot_entity, device, confirmed_at) VALUES(?,?,?,?,?)
          ON CONFLICT(slot) DO UPDATE SET reset_entity=excluded.reset_entity, fastboot_entity=excluded.fastboot_entity, device=excluded.device WHERE slots.kind='ha'`)
          .run(slot.slot, slot.resetEntity, slot.fastbootEntity, slot.device, this.iso())
      }
      const keep = found.slots.map(slot => slot.slot)
      this.db.prepare(`DELETE FROM slots WHERE kind='ha' AND slot NOT IN (${keep.map(() => '?').join(',')}) AND slot NOT IN (SELECT slot FROM boards WHERE slot IS NOT NULL)`).run(...keep)
    })
    const after = JSON.stringify(this.slots().map(slot => [slot.slot, slot.resetEntity, slot.fastbootEntity]))
    if (after !== before) { this.record(actor, null, 'slots-sync', `${found.slots.length} 个槽位`, true); this.changed(null) }
  }

  modules(): ModuleInfo[] {
    return this.modulesManager.list()
  }

  module(id: string): ModuleInfo {
    const mod = this.modulesManager.get(id)
    if (!mod) throw new BoardError('not-found', `没有找到模块：${id}`)
    return mod
  }

  private scriptSlotsSnapshot() {
    return this.db.prepare(`SELECT slot, label, reset_script, fastboot_script FROM slots WHERE kind='script' ORDER BY slot`).all().map(row => ({
      slot: Number(row.slot),
      label: str(row.label),
      resetScript: str(row.reset_script),
      fastbootScript: str(row.fastboot_script),
    }))
  }

  private syncCustomSlotsModuleConfig() {
    const mod = this.customSlotsModule()
    if (mod) {
      this.modulesManager.saveConfig(mod.manifest.id, { slots: this.scriptSlotsSnapshot() })
    }
  }

  moduleConfig(id: string): ModuleConfigState {
    this.module(id)
    const conf = this.modulesManager.getConfig(id)
    if ((id === 'control-home-assistant' || id === 'power-home-assistant') && !conf.url && this.setting('ha.url')) {
      conf.url = this.setting('ha.url')
    }
    if (id === 'control-custom-slots' || id === 'power-custom-slots') {
      conf.slots = this.scriptSlotsSnapshot()
    }
    return { id, config: conf }
  }

  saveModuleConfig(actor: string, id: string, patch: Record<string, unknown>): ModuleConfigState {
    this.module(id)
    const current = this.modulesManager.getConfig(id)
    const updated = { ...current, ...patch }
    this.modulesManager.saveConfig(id, updated)
    if (id === 'control-home-assistant' || id === 'power-home-assistant') {
      if (typeof patch.url === 'string' && patch.url.trim()) {
        try {
          const url = new URL(patch.url.trim())
          this.setSetting('ha.url', url.toString().replace(/\/$/, ''))
        } catch {}
      }
      if (typeof patch.token === 'string' && patch.token.trim()) {
        this.setSetting('ha.token', patch.token.trim())
      }
    }
    this.record(actor, null, 'module-config', id, true, '已更新模块配置')
    this.changed(null)
    return { id, config: updated }
  }

  toggleModule(actor: string, id: string, enabled?: boolean): ModuleInfo {
    const res = this.modulesManager.toggle(id, enabled)
    this.hydrateTargets()
    this.record(actor, null, res ? 'module-enable' : 'module-disable', id, true, res ? '已启用模块' : '已禁用模块')
    this.changed(null)
    return this.module(id)
  }

  async runModuleAction(actor: string, id: string, action: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const mod = this.module(id)
    const config = { ...this.modulesManager.getConfig(id), ...params }
    if (id === 'control-home-assistant' || id === 'power-home-assistant') {
      const ha = this.haConfig()
      config.url ??= ha.url
      config.token ??= ha.token
    }
    try {
      const result = await this.modulesManager.runAction(id, action, { config, ...params }) as any
      if ((id === 'control-home-assistant' || id === 'power-home-assistant') && action === 'discover' && Array.isArray(result?.slots)) {
        transaction(this.db, () => {
          for (const slot of result.slots) {
            this.db.prepare(`INSERT INTO slots(slot, reset_entity, fastboot_entity, device, confirmed_at) VALUES(?,?,?,?,?)
              ON CONFLICT(slot) DO UPDATE SET reset_entity=excluded.reset_entity, fastboot_entity=excluded.fastboot_entity, device=excluded.device WHERE slots.kind='ha'`)
              .run(slot.slot, slot.resetEntity, slot.fastbootEntity, slot.device, this.iso())
          }
        })
      }
      this.record(actor, null, 'module-action', `${id}:${action}`, true)
      this.changed(null)
      return result
    } catch (err) {
      this.record(actor, null, 'module-action', `${id}:${action}`, false, (err as Error).message)
      throw new BoardError('hardware', (err as Error).message)
    }
  }

  moduleSources(): ModuleSource[] {
    try { return this.modulesManager.listSources() }
    catch (err) { throw new BoardError('invalid', (err as Error).message) }
  }

  saveModuleSource(actor: string, input: { id?: string, name: string, url: string, token?: string | null, enabled?: boolean, insecureTls?: boolean }): ModuleSource {
    try {
      const saved = this.modulesManager.saveSource(input)
      this.record(actor, null, 'module-source-save', `${saved.id} (${saved.url})`, true)
      this.changed(null)
      return saved
    } catch (err) {
      const msg = (err as Error).message
      if (msg.includes('不可编辑')) throw new BoardError('forbidden', msg)
      throw new BoardError('invalid', msg)
    }
  }

  removeModuleSource(actor: string, id: string): void {
    try {
      this.modulesManager.removeSource(id)
      this.record(actor, null, 'module-source-remove', id, true)
      this.changed(null)
    } catch (err) {
      const msg = (err as Error).message
      if (msg.includes('不可删除')) throw new BoardError('forbidden', msg)
      if (msg.includes('没有找到')) throw new BoardError('not-found', msg)
      throw new BoardError('invalid', msg)
    }
  }

  async syncModuleSources(actor: string, id?: string) {
    if (id) {
      try {
        const res = await this.modulesManager.syncSource(id)
        this.record(actor, null, 'module-source-sync', `${id} (${res.moduleCount} 个模块)`, true)
        this.changed(null)
        return res
      } catch (err) {
        this.record(actor, null, 'module-source-sync', id, false, (err as Error).message)
        throw new BoardError('hardware', (err as Error).message)
      }
    }
    const results = await this.modulesManager.syncAllSources()
    const okCount = results.filter(r => r.ok).length
    this.record(actor, null, 'module-source-sync', `全部源 (${okCount}/${results.length})`, okCount > 0 || results.length === 0)
    this.changed(null)
    return { results }
  }

  // ---------- Module Auto-Sync Settings ----------

  moduleSyncSettings(): ModuleSyncSettings {
    const enabledRaw = this.setting('module_sync.enabled')
    const enabled = enabledRaw === null ? true : enabledRaw === '1'
    const intervalRaw = Number(this.setting('module_sync.interval_minutes'))
    const intervalMinutes = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? intervalRaw : 10
    const okRaw = this.setting('module_sync.last_ok')
    return {
      enabled,
      intervalMinutes,
      lastAutoSyncAt: this.setting('module_sync.last_at'),
      lastAutoSyncOk: okRaw === null ? null : okRaw === '1',
      lastAutoSyncMessage: this.setting('module_sync.last_message'),
    }
  }

  configureModuleSync(actor: string, input: { enabled: boolean, intervalMinutes?: number }): ModuleSyncSettings {
    if (typeof input.enabled !== 'boolean') {
      throw new BoardError('invalid', 'enabled 必须是布尔值')
    }
    const current = this.moduleSyncSettings()
    let nextMinutes = current.intervalMinutes
    if (input.intervalMinutes !== undefined) {
      if (typeof input.intervalMinutes !== 'number' || !Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 1 || input.intervalMinutes > 43200) {
        throw new BoardError('invalid', '同步间隔必须是 1 到 43200 之间的整数分钟')
      }
      nextMinutes = input.intervalMinutes
    }
    this.setSetting('module_sync.enabled', input.enabled ? '1' : '0')
    this.setSetting('module_sync.interval_minutes', String(nextMinutes))
    const detail = input.enabled ? `每 ${nextMinutes} 分钟` : '已关闭'
    this.record(actor, null, 'module-sync-config', detail, true)
    if (this.moduleAutoSyncActive) this.rescheduleModuleAutoSync()
    this.changed(null)
    return this.moduleSyncSettings()
  }

  startModuleAutoSync(): void {
    this.moduleAutoSyncActive = true
    this.rescheduleModuleAutoSync()
  }

  stopModuleAutoSync(): void {
    this.moduleAutoSyncActive = false
    if (this.moduleAutoSyncTimer) {
      clearInterval(this.moduleAutoSyncTimer)
      this.moduleAutoSyncTimer = null
    }
  }

  private rescheduleModuleAutoSync(): void {
    if (this.moduleAutoSyncTimer) {
      clearInterval(this.moduleAutoSyncTimer)
      this.moduleAutoSyncTimer = null
    }
    if (!this.moduleAutoSyncActive) return
    const cfg = this.moduleSyncSettings()
    if (!cfg.enabled) return
    const ms = cfg.intervalMinutes * 60_000
    this.moduleAutoSyncTimer = setInterval(() => {
      void this.runAutoModuleSync()
    }, ms)
    this.moduleAutoSyncTimer.unref()
  }

  async runAutoModuleSync(): Promise<void> {
    if (this.moduleAutoSyncInFlight || !this.modulesManager.marketplace) return
    const cfg = this.moduleSyncSettings()
    if (!cfg.enabled) return
    this.moduleAutoSyncInFlight = true
    try {
      const results = await this.modulesManager.syncAllSources()
      const okCount = results.filter(r => r.ok).length
      const allOk = results.length === 0 || okCount === results.length
      const failed = results.filter(r => !r.ok)
      const msg = results.length === 0
        ? '没有已启用的模块源'
        : allOk
          ? `已同步 ${okCount}/${results.length} 个来源`
          : `成功 ${okCount}/${results.length} 个来源（${failed.map(f => `${f.id}: ${f.error ?? '失败'}`).join('；')}）`
      this.setSetting('module_sync.last_at', this.iso())
      this.setSetting('module_sync.last_ok', allOk ? '1' : '0')
      this.setSetting('module_sync.last_message', msg)
      await this.checkBoardlabUpdateQuiet()
      this.changed(null)
    } catch (err) {
      this.setSetting('module_sync.last_at', this.iso())
      this.setSetting('module_sync.last_ok', '0')
      this.setSetting('module_sync.last_message', (err as Error).message)
      this.changed(null)
    } finally {
      this.moduleAutoSyncInFlight = false
    }
  }

  // ---------- Version & Update Checker / Ignore / Upgrade ----------

  updateChannel(): UpdateChannel {
    return this.setting('update.channel') === 'preview' ? 'preview' : 'stable'
  }

  private ignoredModuleMap(): Record<string, string> {
    try {
      const raw = this.setting('update.ignored_modules')
      const parsed = raw ? JSON.parse(raw) : {}
      return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {}
    } catch { return {} }
  }

  private setIgnoredModuleMap(map: Record<string, string>): void {
    this.setSetting('update.ignored_modules', Object.keys(map).length ? JSON.stringify(map) : null)
  }

  private ignoredBoardlabMap(): Partial<Record<UpdateChannel, string>> {
    try {
      const raw = this.setting('update.ignored_boardlab')
      const parsed = raw ? JSON.parse(raw) : {}
      return parsed && typeof parsed === 'object' ? parsed as Partial<Record<UpdateChannel, string>> : {}
    } catch { return {} }
  }

  private setIgnoredBoardlabMap(map: Partial<Record<UpdateChannel, string>>): void {
    this.setSetting('update.ignored_boardlab', Object.keys(map).length ? JSON.stringify(map) : null)
  }

  private cachedBoardlabCheck(): { check: UpdateCheckResult, checkedAt: string } | null {
    try {
      const raw = this.setting('update.cached_check')
      if (!raw) return null
      const parsed = JSON.parse(raw) as { check?: UpdateCheckResult, checkedAt?: string }
      if (!parsed.check || !parsed.checkedAt) return null
      return { check: parsed.check, checkedAt: parsed.checkedAt }
    } catch { return null }
  }

  private saveCachedBoardlabCheck(check: UpdateCheckResult): void {
    this.setSetting('update.cached_check', JSON.stringify({ check, checkedAt: this.iso() }))
  }

  private currentBuildInfo() {
    if (this.updateDriver) return this.updateDriver.current()
    return readBuildInfo(defaultRepoRoot())
  }

  private computeModuleUpdates(): ModuleUpdateItem[] {
    const installed = this.modulesManager.list()
    const market = this.modulesManager.listCachedMarket()
    const marketById = new Map(market.map(m => [m.id, m]))
    const ignored = this.ignoredModuleMap()
    const items: ModuleUpdateItem[] = []

    for (const mod of installed) {
      const entry = marketById.get(mod.manifest.id)
      if (!entry) continue
      const currentVersion = mod.installedVersion ?? mod.manifest.version
      const bound = mod.sourceId
        ? entry.sources.find(s => s.sourceId === mod.sourceId)
        : entry.sources[0]
      if (!bound) continue
      if (compareSemver(bound.latestVersion, currentVersion) <= 0) continue
      const ignoredVer = ignored[mod.manifest.id]
      const isIgnored = Boolean(ignoredVer && compareSemver(ignoredVer, bound.latestVersion) >= 0)
      items.push({
        id: mod.manifest.id,
        name: mod.manifest.name,
        currentVersion,
        latestVersion: bound.latestVersion,
        sourceId: bound.sourceId,
        sourceName: bound.sourceName,
        ignored: isIgnored,
      })
    }
    return items
  }

  updatesSummary(): UpdatesSummary {
    const channel = this.updateChannel()
    const current = this.currentBuildInfo()
    const cached = this.cachedBoardlabCheck()
    const matchingCache = cached && cached.check.channel === channel ? cached : null
    const ignoredMap = this.ignoredBoardlabMap()
    const ignoredVer = ignoredMap[channel] ?? null

    let boardlab: BoardlabUpdateInfo
    if (matchingCache) {
      const c = matchingCache.check
      const isIgnored = Boolean(c.updateAvailable && c.latestVersion && ignoredVer === c.latestVersion)
      boardlab = {
        channel,
        currentVersion: current.version,
        currentCommit: current.shortCommit,
        currentTag: current.tag,
        latestVersion: c.latestVersion,
        latestCommit: c.latestCommit,
        latestSummary: c.latestSummary,
        behindCount: c.behindCount,
        status: c.status,
        updateAvailable: c.updateAvailable,
        ignored: isIgnored,
        ignoredVersion: ignoredVer,
        checkedAt: matchingCache.checkedAt,
        error: c.error,
        upgrading: this.boardlabUpgrading,
      }
    } else {
      boardlab = {
        channel,
        currentVersion: current.version,
        currentCommit: current.shortCommit,
        currentTag: current.tag,
        latestVersion: null,
        latestCommit: null,
        latestSummary: null,
        behindCount: null,
        status: 'unknown',
        updateAvailable: false,
        ignored: false,
        ignoredVersion: ignoredVer,
        checkedAt: null,
        error: null,
        upgrading: this.boardlabUpgrading,
      }
    }

    const modules = this.computeModuleUpdates()
    const pendingModuleCount = modules.filter(m => !m.ignored).length
    const hasBoardlabUpdate = boardlab.updateAvailable && !boardlab.ignored

    return { boardlab, modules, pendingModuleCount, hasBoardlabUpdate }
  }

  async checkBoardlabUpdateQuiet(): Promise<void> {
    if (!this.updateDriver) return
    const channel = this.updateChannel()
    try {
      const res = await this.updateDriver.check(channel)
      this.saveCachedBoardlabCheck(res)
    } catch {}
  }

  async checkUpdates(actor: string, options: { syncSources?: boolean } = {}): Promise<UpdatesSummary> {
    if (options.syncSources !== false && this.modulesManager.marketplace) {
      await this.modulesManager.syncAllSources().catch(() => {})
    }
    if (this.updateDriver) {
      const channel = this.updateChannel()
      const res = await this.updateDriver.check(channel)
      this.saveCachedBoardlabCheck(res)
    }
    this.changed(null)
    return this.updatesSummary()
  }

  async setUpdateChannel(actor: string, channel: UpdateChannel): Promise<UpdatesSummary> {
    if (channel !== 'stable' && channel !== 'preview') {
      throw new BoardError('invalid', '更新通道必须是 stable 或 preview')
    }
    this.setSetting('update.channel', channel)
    this.record(actor, null, 'update-channel', channel === 'preview' ? '预览版 (main)' : '稳定版 (Tag)', true)
    if (this.updateDriver) {
      const res = await this.updateDriver.check(channel)
      this.saveCachedBoardlabCheck(res)
    } else {
      this.setSetting('update.cached_check', null)
    }
    this.changed(null)
    return this.updatesSummary()
  }

  ignoreUpdates(actor: string, input: {
    scope: 'module' | 'all-modules' | 'boardlab' | 'clear'
    id?: string
    version?: string
  }): UpdatesSummary {
    const summary = this.updatesSummary()
    if (input.scope === 'module') {
      if (!input.id) throw new BoardError('invalid', '缺少模块 id')
      const item = summary.modules.find(m => m.id === input.id)
      const version = input.version || item?.latestVersion
      if (!version) throw new BoardError('invalid', `模块 ${input.id} 当前没有可忽略的更新版本`)
      const map = this.ignoredModuleMap()
      map[input.id] = version
      this.setIgnoredModuleMap(map)
    } else if (input.scope === 'all-modules') {
      const map = this.ignoredModuleMap()
      for (const item of summary.modules) {
        if (!item.ignored) map[item.id] = item.latestVersion
      }
      this.setIgnoredModuleMap(map)
    } else if (input.scope === 'boardlab') {
      const channel = this.updateChannel()
      const version = input.version || summary.boardlab.latestVersion
      if (!version) throw new BoardError('invalid', '当前没有可忽略的 BoardLab 更新版本')
      const map = this.ignoredBoardlabMap()
      map[channel] = version
      this.setIgnoredBoardlabMap(map)
    } else if (input.scope === 'clear') {
      if (input.id === 'boardlab') {
        const map = this.ignoredBoardlabMap()
        delete map[this.updateChannel()]
        this.setIgnoredBoardlabMap(map)
      } else if (input.id) {
        const map = this.ignoredModuleMap()
        delete map[input.id]
        this.setIgnoredModuleMap(map)
      } else {
        this.setIgnoredModuleMap({})
        this.setIgnoredBoardlabMap({})
      }
    } else {
      throw new BoardError('invalid', `不支持的忽略范围：${String((input as { scope?: unknown }).scope)}`)
    }
    this.changed(null)
    return this.updatesSummary()
  }

  async upgradeBoardlab(actor: string, input: { channel?: UpdateChannel } = {}): Promise<UpgradeResult> {
    if (!this.updateDriver) {
      throw new BoardError('invalid', '当前实例未启用 BoardLab 升级驱动')
    }
    const lockedBoards = this.boards().filter(b => b.lease !== null)
    if (lockedBoards.length > 0) {
      const names = lockedBoards.map(b => `${b.name}（${b.lease!.holder}）`).join('、')
      throw new BoardError('conflict', `当前有 ${lockedBoards.length} 块板子持锁中（${names}），请全部放锁后再升级`)
    }
    if (this.latestScan()?.status === 'running') {
      throw new BoardError('conflict', '当前正在执行扫描，请等待扫描结束后再升级')
    }
    if (this.boardlabUpgrading) {
      throw new BoardError('conflict', 'BoardLab 正在升级中，请勿重复操作')
    }

    const channel = input.channel ?? this.updateChannel()
    if (channel !== 'stable' && channel !== 'preview') {
      throw new BoardError('invalid', '更新通道必须是 stable 或 preview')
    }
    if (channel !== this.updateChannel()) {
      this.setSetting('update.channel', channel)
    }

    this.boardlabUpgrading = true
    this.changed(null)
    try {
      const check = await this.updateDriver.check(channel)
      const res = await this.updateDriver.upgrade(channel, check.latestVersion)
      const ignored = this.ignoredBoardlabMap()
      delete ignored[channel]
      this.setIgnoredBoardlabMap(ignored)
      const postCheck = await this.updateDriver.check(channel).catch(() => null)
      if (postCheck) this.saveCachedBoardlabCheck(postCheck)
      else this.setSetting('update.cached_check', null)
      this.record(actor, null, 'boardlab-upgrade', `${res.fromVersion} → ${res.toVersion} (${channel})`, true, res.message)
      this.changed(null)
      return res
    } catch (err) {
      const msg = (err as Error).message
      this.record(actor, null, 'boardlab-upgrade', channel, false, msg)
      if (err instanceof BoardError) throw err
      throw new BoardError('hardware', msg)
    } finally {
      this.boardlabUpgrading = false
      this.changed(null)
    }
  }

  async moduleMarket(refresh = false): Promise<MarketModule[]> {
    try { return await this.modulesManager.listMarket({ refresh }) }
    catch (err) { throw new BoardError('hardware', (err as Error).message) }
  }

  inspectLocalModule(localPath: string): LocalModulePreview {
    try { return this.modulesManager.inspectLocal(localPath) }
    catch (err) { throw new BoardError('invalid', (err as Error).message) }
  }

  async installModule(actor: string, input: { id?: string, sourceId?: string, version?: string, localPath?: string, mode?: 'link' | 'copy' }): Promise<ModuleInfo> {
    try {
      let mod: ModuleInfo
      if (input.localPath) {
        const mode = input.mode === 'copy' ? 'copy' : 'link'
        mod = this.modulesManager.installLocal(input.localPath, mode)
        this.record(actor, null, 'module-install', `${mod.manifest.id} (${mode === 'link' ? '本地链接' : '本地导入'})`, true)
      } else if (input.id && input.sourceId) {
        mod = await this.modulesManager.installFromSource(input.id, input.sourceId, input.version)
        this.record(actor, null, 'module-install', `${input.id}@${mod.installedVersion ?? mod.manifest.version} ← ${input.sourceId}`, true)
      } else {
        throw new BoardError('invalid', '安装模块需要提供 (id + sourceId) 或 localPath')
      }
      if (mod.manifest.id === 'control-custom-slots' || mod.manifest.id === 'power-custom-slots') this.syncCustomSlotsModuleConfig()
      const ignored = this.ignoredModuleMap()
      if (ignored[mod.manifest.id]) {
        const installedVer = mod.installedVersion ?? mod.manifest.version
        if (compareSemver(installedVer, ignored[mod.manifest.id]!) >= 0) {
          delete ignored[mod.manifest.id]
          this.setIgnoredModuleMap(ignored)
        }
      }
      this.hydrateTargets()
      this.changed(null)
      return mod
    } catch (err) {
      this.record(actor, null, 'module-install', input.id ?? input.localPath ?? 'unknown', false, (err as Error).message)
      if (err instanceof BoardError) throw err
      throw new BoardError('hardware', (err as Error).message)
    }
  }

  uninstallModule(actor: string, id: string): void {
    try {
      this.modulesManager.uninstall(id)
      const ignored = this.ignoredModuleMap()
      if (ignored[id]) {
        delete ignored[id]
        this.setIgnoredModuleMap(ignored)
      }
      this.hydrateTargets()
      this.record(actor, null, 'module-uninstall', id, true)
      this.changed(null)
    } catch (err) {
      const msg = (err as Error).message
      if (msg.includes('没有找到')) throw new BoardError('not-found', msg)
      throw new BoardError('invalid', msg)
    }
  }

  mcpToolAdapter(): DynamicToolAdapter {
    return {
      listTools: (): McpToolDefinition[] => this.modulesManager.listActiveMcpTools().map(({ moduleName, fullName, tool }) => ({
        name: fullName,
        description: `[模块 ${moduleName}] ${tool.description}${tool.requiresLock ? '（需要先持有目标 board 的锁）' : ''}`,
        inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
          ? { type: 'object', ...tool.inputSchema }
          : { type: 'object', properties: {} },
        annotations: {
          ...(typeof tool.readOnlyHint === 'boolean' ? { readOnlyHint: tool.readOnlyHint } : {}),
          ...(typeof tool.destructiveHint === 'boolean' ? { destructiveHint: tool.destructiveHint } : {}),
          ...(typeof tool.idempotentHint === 'boolean' ? { idempotentHint: tool.idempotentHint } : {}),
        },
      })),
      callTool: (fullName, args, caller) => {
        const entry = this.modulesManager.listActiveMcpTools().find(item => item.fullName === fullName)
        if (!entry) return null
        return (async () => {
          const boardArg = typeof args.board === 'string' && args.board.trim() ? args.board.trim() : null
          let lease: { holder: string, purpose: string } | null = null
          if (entry.tool.requiresLock) {
            if (!boardArg) throw new BoardError('invalid', `工具 ${fullName} 需要提供 board 参数并持有该板子的锁`)
            const held = this.authorize(boardArg, caller)
            lease = { holder: held.holder, purpose: held.purpose }
          }
          try {
            const res = await this.modulesManager.invokeMcpTool(entry.moduleId, entry.tool.name, {
              arguments: args,
              caller: { holder: caller.holder },
              config: this.modulesManager.getConfig(entry.moduleId),
              lease,
            })
            this.record(caller.holder, boardArg, 'module-mcp', `${entry.moduleId}:${entry.tool.name}`, true)
            return res
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            this.record(caller.holder, boardArg, 'module-mcp', `${entry.moduleId}:${entry.tool.name}`, false, msg)
            if (err instanceof BoardError) throw err
            throw new BoardError('hardware', msg)
          }
        })()
      },
    }
  }

  reloadModule(actor: string, id: string): ModuleInfo {
    try {
      const mod = this.modulesManager.reload(id)
      this.hydrateTargets()
      this.record(actor, null, 'module-reload', `${id}@${mod.manifest.version}`, true)
      this.changed(null)
      return mod
    } catch (err) {
      const msg = (err as Error).message
      if (msg.includes('没有找到')) throw new BoardError('not-found', msg)
      throw new BoardError('hardware', msg)
    }
  }

  uploadModuleFile(actor: string, id: string, key: string, filename: string, contentBase64: string): ModuleUiFileState {
    try {
      const buf = Buffer.from(contentBase64, 'base64')
      const state = this.modulesManager.uploadFile(id, key, filename, buf)
      this.record(actor, null, 'module-file-upload', `${id}:${key} (${state.filename})`, true)
      this.changed(null)
      return state
    } catch (err) {
      const msg = (err as Error).message
      this.record(actor, null, 'module-file-upload', `${id}:${key}`, false, msg)
      throw new BoardError('invalid', msg)
    }
  }

  restoreModuleFile(actor: string, id: string, key: string): ModuleUiFileState {
    try {
      const state = this.modulesManager.restoreDefaultFile(id, key)
      this.record(actor, null, 'module-file-restore', `${id}:${key}`, true)
      this.changed(null)
      return state
    } catch (err) {
      const msg = (err as Error).message
      this.record(actor, null, 'module-file-restore', `${id}:${key}`, false, msg)
      throw new BoardError('invalid', msg)
    }
  }

  confirmSlots(actor: string, slots: Array<{ slot: number, resetEntity: string | null, fastbootEntity: string | null, device?: string | null }>) {
    transaction(this.db, () => {
      for (const slot of slots) {
        if (!Number.isInteger(slot.slot) || slot.slot < 0) throw new BoardError('invalid', `槽位号不合法：${slot.slot}`)
        for (const entity of [slot.resetEntity, slot.fastbootEntity]) {
          if (entity && !/^(switch|button)\.[a-z0-9_]+$/.test(entity)) throw new BoardError('invalid', `实体名不合法：${entity}`)
        }
        this.db.prepare(`INSERT INTO slots(slot, reset_entity, fastboot_entity, device, confirmed_at) VALUES(?,?,?,?,?)
          ON CONFLICT(slot) DO UPDATE SET reset_entity=excluded.reset_entity, fastboot_entity=excluded.fastboot_entity, device=excluded.device, confirmed_at=excluded.confirmed_at`)
          .run(slot.slot, slot.resetEntity, slot.fastbootEntity, slot.device ?? null, this.iso())
      }
      this.record(actor, null, 'slots-confirm', slots.map(slot => slot.slot).join(','), true)
    })
    this.changed(null)
  }

  /**
   * Create or change a slot driven by scripts. The reset script is required; without a fastboot script the slot can
   * only reset its board. Numbers the Home Assistant controller uses are not available.
   */
  saveScriptSlot(actor: string, input: { slot: number, label?: string | null, resetScript: string, fastbootScript?: string | null }): Slot {
    this.assertCustomSlotsModuleEnabled()
    const slot = input.slot
    if (!Number.isInteger(slot) || slot < 0 || slot > 9999) throw new BoardError('invalid', `槽位号不合法：${slot}`)
    const resetScript = input.resetScript.replace(/\r\n/g, '\n')
    const fastbootScript = (input.fastbootScript ?? '').replace(/\r\n/g, '\n')
    const label = input.label?.trim() || null
    if (!resetScript.trim()) throw new BoardError('invalid', '复位脚本不能为空')
    if (resetScript.length > SCRIPT_LIMIT || fastbootScript.length > SCRIPT_LIMIT) throw new BoardError('invalid', '脚本太长（最多 64 KB）')
    if (label && label.length > 60) throw new BoardError('invalid', '名称太长（最多 60 个字符）')
    const existing = this.db.prepare('SELECT kind FROM slots WHERE slot=?').get(slot)
    if (existing && existing.kind !== 'script') throw new BoardError('conflict', `槽位 ${slot} 属于 Home Assistant 控制器，换一个槽位号`)
    this.db.prepare(`INSERT INTO slots(slot, kind, label, reset_script, fastboot_script, confirmed_at) VALUES(?,'script',?,?,?,?)
      ON CONFLICT(slot) DO UPDATE SET label=excluded.label, reset_script=excluded.reset_script, fastboot_script=excluded.fastboot_script, confirmed_at=excluded.confirmed_at`)
      .run(slot, label, resetScript, fastbootScript.trim() ? fastbootScript : null, this.iso())
    this.syncCustomSlotsModuleConfig()
    this.record(actor, null, 'slot-save', `槽位 ${slot}${label ? `（${label}）` : ''}${fastbootScript.trim() ? '' : '，只能复位'}`, true)
    this.changed(null)
    return this.slots().find(item => item.slot === slot)!
  }

  removeScriptSlot(actor: string, slot: number) {
    this.assertCustomSlotsModuleEnabled()
    const row = this.db.prepare('SELECT kind FROM slots WHERE slot=?').get(slot)
    if (!row) throw new BoardError('not-found', `没有槽位 ${slot}`)
    if (row.kind !== 'script') throw new BoardError('invalid', `槽位 ${slot} 来自 Home Assistant，不能在这里删除`)
    const board = this.db.prepare('SELECT name FROM boards WHERE slot=?').get(slot)
    if (board) throw new BoardError('conflict', `槽位 ${slot} 上还有板子 ${board.name}，先移除板子`)
    if (this.heldLease(slotKey(slot))) throw new BoardError('locked', `槽位 ${slot} 正被使用`)
    this.db.prepare('DELETE FROM slots WHERE slot=?').run(slot)
    this.syncCustomSlotsModuleConfig()
    this.record(actor, null, 'slot-remove', `槽位 ${slot}`, true)
    this.changed(null)
  }

  // ---------- remote labs ----------

  private labDriver(id: string): LabDriver {
    const driver = this.options.labs?.[id]
    if (!driver) throw new BoardError('not-found', `没有实验室 ${id}`)
    return driver
  }

  private labConfig(id: string): LabConfig {
    const get = (key: string) => this.setting(`lab.${id}.${key}`)
    if (get('enabled') !== '1') throw new BoardError('invalid', `实验室 ${id} 没有开启`)
    const url = get('url'), username = get('username'), password = get('password')
    if (!url || !username || !password) throw new BoardError('invalid', `实验室 ${id} 的地址、账号或密码没有填`)
    return { url, username, password, jump: get('jump') ?? this.labDriver(id).defaultJump(new URL(url)) }
  }

  /** The lab a board sits in, with what reaching it takes; null for a board on this machine. */
  private labOf(board: string): { id: string, device: string, driver: LabDriver, config: LabConfig } | null {
    const row = this.db.prepare('SELECT lab, lab_device FROM boards WHERE name=?').get(board)
    if (!row?.lab) return null
    const id = String(row.lab)
    return { id, device: String(row.lab_device), driver: this.labDriver(id), config: this.labConfig(id) }
  }

  labSettings(): LabSettings[] {
    return Object.entries(this.options.labs ?? {}).map(([id, driver]) => {
      const get = (key: string) => this.setting(`lab.${id}.${key}`)
      const flag = (key: string) => { const value = get(key); return value === null ? null : value === '1' }
      const url = get('url')
      return {
        id, kind: driver.kind, enabled: get('enabled') === '1', url, username: get('username'), hasPassword: !!get('password'),
        jump: get('jump'), defaultJump: url ? driver.defaultJump(new URL(url)) : null, devices: get('devices'),
        manual: get('manual') === '1', picked: this.picked(id),
        verifiedAt: get('verified_at'), verifyOk: flag('verify_ok'), verifyMessage: get('verify_message'),
        syncedAt: get('synced_at'), syncOk: flag('sync_ok'), syncMessage: get('sync_message'),
      }
    })
  }

  /** The lab's names for the boards added to it by hand, in the order they were added. */
  private picked(id: string): string[] {
    return (this.setting(`lab.${id}.picked`) ?? '').split(' ').filter(Boolean)
  }

  /**
   * Save a lab's access and whether boardd uses it. The password is write-only: omit it to keep the stored one. Enabling
   * checks the access and lists the lab's boards; disabling takes them off the list, once nobody holds any of them.
   * `manual` lists only the boards added by hand instead of those in the range; both lists are kept for switching back.
   */
  async configureLab(actor: string, id: string, input: { enabled: boolean, url?: string | null, username?: string | null, password?: string | null, jump?: string | null, devices?: string | null, manual?: boolean }): Promise<LabSettings> {
    this.labDriver(id)
    const key = (name: string) => `lab.${id}.${name}`
    let url: string | null = null
    if (input.url?.trim()) {
      let parsed: URL
      try { parsed = new URL(input.url.trim()) } catch { throw new BoardError('invalid', '实验室地址不合法') }
      if (!/^https?:$/.test(parsed.protocol)) throw new BoardError('invalid', '实验室地址须是 http 或 https')
      url = parsed.toString().replace(/\/$/, '')
    }
    const jump = input.jump?.trim() || null
    if (jump && !JUMP.test(jump)) throw new BoardError('invalid', `跳板机格式不对：${jump}（要写成 user@host 或 user@host:port）`)
    const devices = (input.devices ?? '').split(/[\s,]+/).filter(Boolean)
    const bad = devices.find(item => !DEVICE_PATTERN.test(item))
    if (bad) throw new BoardError('invalid', `设备范围里有不合法的名字：${bad}（只能用字母、数字、点、横线、下划线和 *）`)
    const username = input.username?.trim() || null
    const password = input.password || this.setting(key('password'))
    if (input.enabled && (!url || !username || !password)) throw new BoardError('invalid', '开启实验室要先填地址、账号和密码')
    if (!input.enabled) {
      const held = this.db.prepare(`SELECT leases.board, leases.holder FROM leases JOIN boards ON boards.name = leases.board WHERE boards.lab=? AND leases.status='held' LIMIT 1`).get(id)
      if (held) throw new BoardError('locked', `${String(held.board)} 正被 ${String(held.holder)} 使用，放锁以后才能关掉实验室`)
    }
    transaction(this.db, () => {
      this.setSetting(key('enabled'), input.enabled ? '1' : '0')
      this.setSetting(key('url'), url)
      this.setSetting(key('username'), username)
      if (input.password) this.setSetting(key('password'), input.password)
      this.setSetting(key('jump'), jump)
      this.setSetting(key('devices'), devices.length ? devices.join(' ') : null)
      this.setSetting(key('manual'), input.manual ? '1' : null)
      if (!input.enabled) this.dropLabBoards(id, () => true)
    })
    this.record(actor, null, 'lab-config', `${id}${input.enabled ? ' 开启' : ' 关闭'}`, true, input.password ? '已更新密码' : null)
    this.changed(null)
    if (input.enabled) return this.testLab(actor, id)
    return this.labSettings().find(lab => lab.id === id)!
  }

  /** Check a lab's access, then list its boards again. */
  async testLab(actor: string, id: string): Promise<LabSettings> {
    const config = this.labConfig(id)
    let ok = true, message: string
    try { message = await this.labDriver(id).verify(config) }
    catch (error) { ok = false; message = (error as Error).message }
    this.setSetting(`lab.${id}.verified_at`, this.iso())
    this.setSetting(`lab.${id}.verify_ok`, ok ? '1' : '0')
    this.setSetting(`lab.${id}.verify_message`, message)
    this.record(actor, null, 'lab-test', id, ok, message)
    // A lab whose jump host is out of reach still has power and consoles.
    await this.syncLab(id, actor).catch(() => {})
    this.changed(null)
    return this.labSettings().find(lab => lab.id === id)!
  }

  /** List every enabled lab's boards again; a lab that cannot be read keeps what it had. */
  async syncLabs(): Promise<void> {
    for (const lab of this.labSettings().filter(item => item.enabled)) await this.syncLab(lab.id).catch(() => {})
  }

  /**
   * List a lab's boards: each one in its device range, or added by hand when the lab takes them that way, becomes the
   * board `<lab>-<device>` here, with the lab's serial port and download port as its chip. Boards that left the range,
   * the hand-added list or the lab go, unless someone holds them.
   */
  async syncLab(id: string, actor = 'boardd'): Promise<void> {
    this.applyLab(id, await this.listLab(id), actor)
  }

  private labStatus(id: string, ok: boolean, message: string) {
    this.setSetting(`lab.${id}.synced_at`, this.iso())
    this.setSetting(`lab.${id}.sync_ok`, ok ? '1' : '0')
    this.setSetting(`lab.${id}.sync_message`, message)
  }

  /** Every board the lab has, listed here or not; a failure becomes the lab's listing status. */
  private async listLab(id: string): Promise<LabDevice[]> {
    const config = this.labConfig(id)
    try {
      return await this.invoke<LabDevice[]>(`lab:${id}`, 'lab.inventory@1', 'list', {
        kind: 'lab', labId: id, driver: this.labDriver(id), lab: config,
      }, { holder: 'boardd' })
    }
    catch (error) {
      this.labStatus(id, false, (error as Error).message)
      this.changed(null)
      throw new BoardError('hardware', (error as Error).message)
    }
  }

  private applyLab(id: string, all: LabDevice[], actor: string) {
    const range = this.setting(`lab.${id}.devices`)
    const manual = this.setting(`lab.${id}.manual`) === '1'
    const picked = this.picked(id)
    const wanted = manual ? (name: string) => picked.includes(name) : deviceFilter(range)
    const devices = all.filter(device => wanted(device.name))
    const missing = manual ? picked.filter(name => !all.some(device => device.name === name)) : []
    const listing = () => JSON.stringify(this.db.prepare('SELECT boards.name, chips.serial_path, chips.download_usb_path FROM boards LEFT JOIN chips ON chips.board = boards.name WHERE boards.lab=? ORDER BY boards.name').all(id))
    const known = () => JSON.stringify([...this.labDevices].filter(([name]) => name.startsWith(`${id}-`)))
    const before = listing(), beforeStatus = known()
    const seen = this.iso()
    const listed = new Set<string>(), clashes: string[] = []
    let kept: string[] = []
    transaction(this.db, () => {
      for (const device of devices) {
        const name = `${id}-${device.name}`
        const existing = this.db.prepare('SELECT lab, lab_device FROM boards WHERE name=?').get(name)
        if (!BOARD_NAME.test(name) || (existing && (existing.lab !== id || existing.lab_device !== device.name))) { clashes.push(device.name); continue }
        listed.add(name)
        const soc = device.model && /^k\d+$/i.test(device.model) ? device.model.toLowerCase() : null
        this.db.prepare(`INSERT INTO boards(name, product, soc, source, lab, lab_device, last_seen_at) VALUES(?,?,?,'lab',?,?,?)
          ON CONFLICT(name) DO UPDATE SET product=COALESCE(excluded.product, boards.product), soc=COALESCE(excluded.soc, boards.soc), last_seen_at=excluded.last_seen_at`)
          .run(name, device.model, soc, id, device.name, seen)
        // A download port learned when the board last entered download mode stays until the lab names another.
        this.upsertChip(name, 'die0', { serial_path: device.serialPort, last_seen_at: seen, ...(device.downloadUsbPath ? { download_usb_path: device.downloadUsbPath } : {}) })
      }
      kept = this.dropLabBoards(id, name => !listed.has(name))
    })
    for (const name of [...this.labDevices.keys()]) if (name.startsWith(`${id}-`) && !listed.has(name)) this.labDevices.delete(name)
    for (const device of devices) if (listed.has(`${id}-${device.name}`)) this.labDevices.set(`${id}-${device.name}`, device)
    const message = [
      `列出 ${listed.size} 块（实验室共 ${all.length} 台，${manual ? `手动添加 ${picked.length} 块` : range ? `范围 ${range}` : '全部列出'}）`,
      ...(missing.length ? [`实验室里已经没有：${missing.join(', ')}`] : []),
      ...(clashes.length ? [`和已有的板子重名，没有列出：${clashes.join(', ')}`] : []),
      ...(kept.length ? [`${kept.join(', ')} 已经不在${manual ? '手动添加的板子' : '范围'}里，有人在用，先留着`] : []),
    ].join('；')
    this.labStatus(id, true, message)
    if (listing() !== before) this.record(actor, null, 'lab-sync', id, true, message)
    if (listing() !== before || known() !== beforeStatus) this.changed(null)
  }

  /**
   * Add one of a lab's boards by hand, by the lab's name for it or by its IP. The name is what is kept, so the board
   * stays when the lab hands it another address.
   */
  async addLabBoard(actor: string, id: string, target: string): Promise<LabSettings> {
    this.labDriver(id)
    if (this.setting(`lab.${id}.manual`) !== '1') throw new BoardError('invalid', `实验室 ${id} 按范围列出板子，改成手动添加后才能一块块加`)
    const wanted = target.trim()
    if (!wanted) throw new BoardError('invalid', '填设备名或 IP')
    const all = await this.listLab(id)
    const found = all.filter(device => device.name === wanted || device.ip === wanted)
    if (!found.length) throw new BoardError('not-found', `实验室 ${id} 里没有设备名或 IP 是 ${wanted} 的板子`)
    if (found.length > 1) throw new BoardError('conflict', `${wanted} 对上了好几块板子：${found.map(device => device.name).join(', ')}，改填设备名`)
    const device = found[0]!
    const picked = this.picked(id)
    if (picked.includes(device.name)) throw new BoardError('conflict', `${device.name}${device.ip ? `（${device.ip}）` : ''} 已经加过了`)
    this.setSetting(`lab.${id}.picked`, [...picked, device.name].join(' '))
    this.record(actor, `${id}-${device.name}`, 'lab-add', `${id} ${device.name}${device.ip ? `（${device.ip}）` : ''}`, true)
    this.applyLab(id, all, actor)
    this.changed(null)
    return this.labSettings().find(lab => lab.id === id)!
  }

  /** Take a board added by hand off the lab's list; a board somebody holds has to be released first. */
  removeLabBoard(actor: string, id: string, device: string): LabSettings {
    this.labDriver(id)
    const picked = this.picked(id)
    if (!picked.includes(device)) throw new BoardError('not-found', `实验室 ${id} 没有手动添加过 ${device}`)
    const name = `${id}-${device}`
    const held = this.heldLease(name)
    if (held) throw new BoardError('locked', `${name} 正被 ${held.holder} 使用，放锁以后才能去掉`)
    transaction(this.db, () => {
      this.setSetting(`lab.${id}.picked`, picked.filter(item => item !== device).join(' ') || null)
      if (this.setting(`lab.${id}.manual`) === '1') this.dropLabBoards(id, item => item === name)
    })
    this.record(actor, name, 'lab-remove', `${id} ${device}`, true)
    this.changed(null)
    return this.labSettings().find(lab => lab.id === id)!
  }

  /** Take a lab's boards that `drop` names off the list, except held ones, which are returned. */
  private dropLabBoards(id: string, drop: (name: string) => boolean): string[] {
    const kept: string[] = []
    for (const row of this.db.prepare('SELECT name FROM boards WHERE lab=?').all(id)) {
      const name = String(row.name)
      if (!drop(name)) continue
      if (this.db.prepare(`SELECT 1 FROM leases WHERE board=? AND status='held'`).get(name)) { kept.push(name); continue }
      this.db.prepare('DELETE FROM lease_waiters WHERE board=?').run(name)
      this.db.prepare('DELETE FROM boards WHERE name=?').run(name)
      this.kernel.registry.removeTarget(name)
      this.labDevices.delete(name)
    }
    return kept
  }

  // ---------- inventory ----------

  /** Register a board by hand; its chips' serial ports and download ports are whatever the person states. */
  addBoard(actor: string, input: { name: string, slot?: number | null, product?: string | null, chips?: Array<{ die?: string, serialPath?: string | null, alias?: string | null, downloadUsbPath?: string | null, usbId?: string | null }> }) {
    if (!BOARD_NAME.test(input.name)) throw new BoardError('invalid', `板名不合法：${input.name}`)
    transaction(this.db, () => {
      if (this.db.prepare('SELECT 1 FROM boards WHERE name=?').get(input.name)) throw new BoardError('conflict', `已有板子 ${input.name}`)
      if (input.slot != null && this.db.prepare('SELECT 1 FROM boards WHERE slot=?').get(input.slot)) throw new BoardError('conflict', `槽位 ${input.slot} 已有别的板子`)
      const product = input.product ?? null
      this.db.prepare(`INSERT INTO boards(name, slot, product, soc, source) VALUES(?,?,?,?,'manual')`).run(input.name, input.slot ?? null, product, product ? socOf(product) : null)
      ;(input.chips ?? []).forEach((chip, index) => {
        this.db.prepare('INSERT INTO chips(board, die, serial_path, alias, download_usb_path, usb_id) VALUES(?,?,?,?,?,?)')
          .run(input.name, chip.die ?? `die${index}`, chip.serialPath ?? null, chip.alias ?? null, chip.downloadUsbPath ?? null, chip.usbId ?? null)
      })
      this.record(actor, input.name, 'add', input.slot != null ? `槽位 ${input.slot}` : null, true)
    })
    this.ensureTarget(input.name)
    this.changed(input.name)
  }

  removeBoard(actor: string, name: string) {
    const board = this.board(name)
    if (board.remote) throw new BoardError('invalid', `${name} 来自远端模块 ${board.remote.moduleId}，请在对应模块中断开或移除远端连接`)
    if (board.lab) throw new BoardError('invalid', `${name} 跟着实验室 ${board.lab.id} 的设置走：在设置里改设备范围、去掉手动添加的板子，或关掉实验室`)
    if (board.lease) throw new BoardError('locked', `${name} 正被 ${board.lease.holder} 使用`)
    this.db.prepare('DELETE FROM boards WHERE name=?').run(name)
    this.kernel.registry.removeTarget(name)
    this.record(actor, name, 'remove', null, true)
    this.changed(name)
  }

  exportToml(): string {
    const boards: TomlTable = {}
    // Lab and remote-module boards are dynamic, not kept by hand.
    for (const board of this.boards().filter(item => !item.lab && !item.remote)) {
      const table: TomlTable = {}
      if (board.slot !== null) table.slot = board.slot
      if (board.serial) table.board_serial = board.serial
      if (board.product) table.product_name = board.product
      if (board.baseMac) table.base_mac = board.baseMac
      for (const chip of board.chips) {
        const hints: TomlTable = { baud: chip.baud }
        if (chip.alias) hints.serial_alias = chip.alias
        if (chip.serialPath) hints.serial_device = chip.serialPath
        if (chip.downloadUsbPath) hints.download_usb_path = chip.downloadUsbPath
        if (chip.usbId) hints.usb_vid_pid = chip.usbId
        table[chip.die] = hints
      }
      boards[board.name] = table
    }
    return `# Exported by boardd at ${this.iso()}. boardd's database is the authority.\nschema_version = 2\n\n${formatToml({ boards })}`
  }

  updateBoard(actor: string, name: string, patch: { notes?: string | null, slot?: number | null }) {
    const board = this.board(name)
    if (board.remote) throw new BoardError('invalid', `${name} 是远端插槽板子，不能在本地修改登记信息`)
    if (board.lab && patch.slot !== undefined) throw new BoardError('invalid', `${name} 在实验室里，没有控制槽位`)
    if (patch.notes !== undefined) this.db.prepare('UPDATE boards SET notes=? WHERE name=?').run(patch.notes, name)
    if (patch.slot !== undefined) {
      try { this.db.prepare('UPDATE boards SET slot=? WHERE name=?').run(patch.slot, name) }
      catch { throw new BoardError('conflict', `槽位 ${patch.slot} 已有别的板子`) }
    }
    this.record(actor, name, 'edit', JSON.stringify(patch), true)
    this.changed(name)
  }

  // ---------- scan ----------

  scan(id: string): Scan {
    const row = this.db.prepare('SELECT * FROM scans WHERE id=?').get(id)
    if (!row) throw new BoardError('not-found', `没有这次扫描：${id}`)
    return {
      id: String(row.id), holder: String(row.holder), scope: JSON.parse(String(row.scope)), status: row.status as Scan['status'],
      startedAt: String(row.started_at), finishedAt: str(row.finished_at), message: str(row.message), result: JSON.parse(String(row.result)),
      steps: this.db.prepare('SELECT * FROM scan_steps WHERE scan_id=? ORDER BY seq').all(id).map(step => ({
        seq: Number(step.seq), at: String(step.at), slot: step.slot === null ? null : Number(step.slot), kind: String(step.kind),
        summary: String(step.summary), data: JSON.parse(String(step.data)),
      })),
    }
  }

  latestScan(): Scan | null {
    const row = this.db.prepare('SELECT id FROM scans ORDER BY started_at DESC LIMIT 1').get()
    return row ? this.scan(String(row.id)) : null
  }

  evidence(scanId: string): Array<{ slot: number | null, kind: string, label: string, body: string, at: string }> {
    return this.db.prepare('SELECT * FROM scan_evidence WHERE scan_id=? ORDER BY id').all(scanId).map(row => ({
      slot: row.slot === null ? null : Number(row.slot), kind: String(row.kind), label: String(row.label), body: String(row.body), at: String(row.at),
    }))
  }

  /**
   * Start a scan. Requires explicit confirmation and every target lease up front; it runs in the background. The slot
   * table is refreshed from Home Assistant first; if HA cannot be read, the stored slots are used.
   */
  private effectiveScanTiming(): ScanTiming {
    const base: ScanTiming = { ...DEFAULT_TIMING, ...(this.options.scanTiming ?? {}) }
    const mod = this.scanModule()
    if (!mod || !mod.enabled) return base
    const conf = this.modulesManager.getConfig(mod.manifest.id)
    const num = (v: unknown, fallback: number | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback)
    return {
      ...base,
      usbId: typeof conf.usbId === 'string' && conf.usbId.trim() ? conf.usbId.trim() : base.usbId,
      productPattern: typeof conf.productPattern === 'string' && conf.productPattern.trim() ? conf.productPattern.trim() : base.productPattern,
      minorMs: num(conf.minorMs, base.minorMs) ?? base.minorMs,
      windowMs: num(conf.windowMs, base.windowMs) ?? base.windowMs,
      quietMs: num(conf.quietMs, base.quietMs) ?? base.quietMs,
      settleMaxMs: num(conf.settleMaxMs, base.settleMaxMs) ?? base.settleMaxMs,
      bootSettleMaxMs: num(conf.bootSettleMaxMs, base.bootSettleMaxMs),
      rounds: num(conf.rounds, base.rounds) ?? base.rounds,
    }
  }

  async startScan(holder: string, input: { slots?: number[], boards?: string[], confirmed: boolean }): Promise<Scan> {
    this.assertScanModuleEnabled()
    if (!input.confirmed) throw new BoardError('forbidden', '扫描会复位并切换板子，需要用户确认')
    if (this.scanAbort) throw new BoardError('conflict', '已有扫描在进行')
    if (this.haModuleEnabled() && this.setting('ha.url') && this.setting('ha.token')) await this.syncSlots(holder).catch(() => {})
    const known = this.slots()
    let scope = input.slots?.length ? input.slots : known.map(slot => slot.slot)
    if (input.boards?.length) scope = input.boards.map(name => this.slotOf(name).slot)
    scope = [...new Set(scope)].sort((a, b) => a - b)
    for (const slot of scope) {
      const found = known.find(item => item.slot === slot)
      if (!found) throw new BoardError('not-found', `没有槽位 ${slot}`)
      if (found.kind === 'ha') this.assertHaModuleEnabled()
      if (!found.canFastboot && !found.canReset) throw new BoardError('invalid', `槽位 ${slot} 既不能复位也不能 fastboot`)
    }
    if (!scope.length) throw new BoardError('invalid', '没有可扫描的槽位')
    if (scope.some(slot => known.find(item => item.slot === slot)!.kind === 'ha')) this.haConfig()
    const targets = scope.map(slot => {
      const board = this.db.prepare('SELECT name FROM boards WHERE slot=?').get(slot)
      return { slot, board: board ? String(board.name) : null, target: board ? String(board.name) : slotKey(slot) }
    })

    const id = randomUUID()
    const tokens = transaction(this.db, () => {
      // A scan stops every serial-mux daemon and switches boards around, so anyone holding any board, the scanner included, rules it out.
      const held = this.db.prepare(`SELECT board, holder FROM leases WHERE status='held' ORDER BY started_at LIMIT 1`).get()
      if (held) throw new BoardError('locked', `${String(held.board)} 正被 ${String(held.holder)} 使用，扫描未开始`)
      this.db.prepare('INSERT INTO scans(id, holder, scope, status, started_at) VALUES(?,?,?,?,?)').run(id, holder, JSON.stringify(scope), 'running', this.iso())
      return targets.map(({ target }) => ({ target, token: this.grant(target, holder, `扫描 ${id.slice(0, 8)}`).token, own: false }))
    })
    this.scanAbort = { id, cancelled: false }
    this.record(holder, null, 'scan', `槽位 ${scope.join(', ')}`, true)
    this.changed(null)
    void this.executeScan(id, holder, targets, tokens)
    return this.scan(id)
  }

  cancelScan(holder: string, id: string) {
    if (this.scanAbort?.id !== id) throw new BoardError('conflict', '这次扫描已经结束')
    this.scanAbort.cancelled = true
    this.record(holder, null, 'scan-cancel', id, true)
  }

  private async executeScan(id: string, holder: string, targets: Array<{ slot: number, board: string | null, target: string }>, tokens: Array<{ target: string, token: string | null, own: boolean }>) {
    let seq = 0
    const caller = (target: string) => ({ holder, token: tokens.find(item => item.target === target)?.token ?? null })
    const targetOf = (slot: number) => targets.find(item => item.slot === slot)!.target
    const publish = () => this.emit({ type: 'scan', scan: this.scan(id) })
    const report = {
      step: (slot: number | null, kind: string, summary: string, data: unknown = null) => {
        this.db.prepare('INSERT INTO scan_steps(scan_id, seq, at, slot, kind, summary, data) VALUES(?,?,?,?,?,?,?)').run(id, ++seq, this.iso(), slot, kind, summary, JSON.stringify(data ?? null))
        publish()
      },
      evidence: (slot: number | null, kind: string, label: string, body: string) => {
        this.db.prepare('INSERT INTO scan_evidence(scan_id, slot, kind, label, body, at) VALUES(?,?,?,?,?,?)').run(id, slot, kind, label, stripAnsi(body), this.iso())
      },
      cancelled: () => this.scanAbort?.cancelled ?? false,
    }
    let minorPath: string | null = null
    const scanModFile = this.modulesManager.resolveFile('tools-scan', 'minor-board-info')
    if (scanModFile) {
      minorPath = scanModFile.path
    } else if (this.firmware().some(item => item.soc === 'k3' && item.purpose === 'minor-board-info')) {
      try { minorPath = this.verifiedFirmware('minor-board-info', 'k3').path }
      catch (error) { report.step(null, 'prepare', (error as Error).message) }
    }
    const scanTiming = this.effectiveScanTiming()
    const hw = this.options.hardware
    let status: Scan['status'] = 'done', message: string | null = null, rows: ScanRow[] = []
    const listeners = new Set<string>()
    try {
      rows = await runScan({
        serialAdapters: () => hw.serialAdapters(),
        stopMux: () => this.mux.stopAll(),
        listen: async adapter => { const alias = await this.mux.start(adapter, `port-${adapterPortName(adapter, hw.serialAdapters())}`); listeners.add(alias); return alias },
        watch: async (alias, onData) => {
          const session = await this.mux.open(alias)
          session.onOutput(data => onData(data.toString('utf8')))
          return () => session.close()
        },
        // The scan listens for windowMs after every press, longer than the late reset.
        fastboot: slot => this.control(targetOf(slot), caller(targetOf(slot)), 'fastboot', false),
        reset: slot => this.control(targetOf(slot), caller(targetOf(slot)), 'reset'),
        usb: () => hw.usb(),
        stage: usbPath => stageAndContinue(hw.fastboot, usbPath, minorPath!),
        sleep: this.sleep,
        now: this.now,
      }, targets.map(({ slot, board }) => ({ slot, board, fastboot: this.slots().find(item => item.slot === slot)!.canFastboot })), minorPath, report, scanTiming)
      this.propose(id, rows)
    } catch (error) {
      status = error instanceof ScanCancelled ? 'cancelled' : 'failed'
      message = (error as Error).message
    } finally {
      this.scanAbort = null
      for (const failure of await this.restoreConsoles()) report.step(null, 'console', failure)
      // Listeners no registered board took over go away; applying a proposal starts its board's own daemon.
      const claimed = new Set(this.boards().flatMap(board => board.chips.map(chip => chip.alias)))
      for (const alias of listeners) {
        if (claimed.has(alias)) continue
        try { await this.mux.stop(alias) } catch (error) { report.step(null, 'console', `没能停掉临时监听 ${alias}：${(error as Error).message}`) }
      }
      this.db.prepare('UPDATE scans SET status=?, finished_at=?, message=?, result=? WHERE id=?').run(status, this.iso(), message, JSON.stringify(rows), id)
      for (const { target, token, own } of tokens) {
        if (own || !token) continue
        try { this.unlock(target, { holder, token }) } catch {}
      }
      this.record(holder, null, 'scan-end', id, status === 'done', message)
      publish()
      this.changed(null)
    }
  }

  private async handleConsoleBackendReady(): Promise<void> {
    if (!this.mux || this.scanAbort) return
    try {
      await this.restoreConsoles()
    } catch {}
    this.changed(null)
  }

  /**
   * Run each registered serial port's daemon under its board's alias again, then gate it as its lock says. A scan
   * listens on every port under `port-*` names and daemons do not outlive a reboot or keep their gate across a restart.
   */
  async restoreConsoles(): Promise<string[]> {
    const adapters = this.options.hardware.serialAdapters()
    const failures: string[] = []
    for (const board of this.boards()) failures.push(...await this.bindConsoles(board.name, adapters))
    return failures
  }

  /**
   * Run each of a board's serial ports under the name it should have — the board's name, or `<board>-<die>` once it has
   * several chips — and record that name. Names the board no longer uses are stopped, and the ports are gated as the
   * lock says. Returns what could not be started.
   */
  private bindConsoles(name: string, adapters?: SerialAdapter[]): Promise<string[]> {
    const run = this.consoleBinding.then(() => this.bindConsolesNow(name, adapters))
    this.consoleBinding = run.catch(() => {})
    return run
  }

  private async bindConsolesNow(name: string, adapters = this.options.hardware.serialAdapters()): Promise<string[]> {
    const board = this.boards().find(item => item.name === name)
    if (!board || board.lab || board.remote) return []
    const failures: string[] = []
    const wanted = new Set<string>()
    for (const chip of board.chips) {
      if (!chip.serialPath) continue
      const alias = board.chips.length > 1 ? `${name}-${chip.die}` : name
      wanted.add(alias)
      if (chip.alias !== alias) this.db.prepare('UPDATE chips SET alias=? WHERE board=? AND die=?').run(alias, name, chip.die)
      const adapter = adapters.find(item => item.link === chip.serialPath)
      if (!adapter) continue
      try { await this.mux.start(adapter, alias) }
      catch (error) {
        const message = `${name}.${chip.die} 的串口 ${alias} 没能启动：${(error as Error).message}`
        failures.push(message)
        this.record('boardd', name, 'console-restore', alias, false, message)
      }
    }
    for (const chip of board.chips) {
      if (!chip.alias || wanted.has(chip.alias)) continue
      try { await this.mux.stop(chip.alias) } catch {}
    }
    await this.syncGates(name)
    return failures
  }

  private propose(scanId: string, rows: ScanRow[]) {
    const insert = (kind: ProposalKind, board: string | null, slot: number, summary: string, change: Record<string, unknown>) =>
      this.db.prepare(`INSERT INTO proposals(id, scan_id, kind, board, slot, summary, change, status) VALUES(?,?,?,?,?,?,?,'pending')`)
        .run(randomUUID(), scanId, kind, board, slot, summary, JSON.stringify(change))
    this.db.prepare(`UPDATE proposals SET status='rejected' WHERE status='pending'`).run()
    const resetOnly = new Set(this.slots().filter(slot => !slot.canFastboot).map(slot => slot.slot))
    for (const row of rows) {
      if (!row.chips.length) continue
      const board = row.board ? this.board(row.board) : null
      const product = row.chips.find(chip => chip.product)?.product ?? null
      if (!board) {
        // A board is only registered once its product name is read; its name comes from that product. A slot that can
        // only reset never reads one, so the person applying the proposal names the board.
        if (product) insert('new-board', null, row.slot, `槽位 ${row.slot} 发现新板子（${product}）`, { name: boardName(product, row.slot), product, chips: row.chips })
        else if (resetOnly.has(row.slot)) insert('new-board', null, row.slot, `槽位 ${row.slot} 发现新板子（只能复位，读不到型号，填板名后应用）`, { name: null, product: null, chips: row.chips })
        else row.flags.push('认不出型号，没有登记为板子；按上面的原因处理后重新扫描')
        continue
      }
      if (resetOnly.has(row.slot)) {
        // Without download ports a scan cannot tell a board's chips apart, and boot logs come and go. Registered ports
        // keep their dies, ports not seen before become new dies, and registered ports that stayed silent are only
        // reported rather than proposed as moves.
        let next = Math.max(-1, ...board.chips.map(chip => Number(chip.die.match(/^die(\d+)$/)?.[1] ?? -1))) + 1
        for (const chip of row.chips) {
          const known = board.chips.find(item => item.serialPath === chip.serialPath)
          if (known) { chip.die = known.die; chip.pending = false; continue }
          chip.die = `die${next++}`
          if (chip.serialPath) insert('serial-moved', board.name, row.slot, `${board.name} 新增芯片 ${chip.die}，串口 ${chip.serialPath}`, { die: chip.die, serialPath: chip.serialPath })
        }
        for (const known of board.chips) {
          if (known.serialPath && !row.chips.some(chip => chip.serialPath === known.serialPath)) row.flags.push(`${board.name}.${known.die} 的串口这次没有响应，登记保持不变`)
        }
        continue
      }
      if (product && board.product && product !== board.product) {
        insert('replace-board', board.name, row.slot, `槽位 ${row.slot} 的型号从 ${board.product} 变成 ${product}，可能换了板子`, { product, chips: row.chips })
        continue
      }
      // Boards a scan registered under a placeholder name take the name of the product now read.
      const rename = product && board.source === 'scan' && PLACEHOLDER.test(board.name) ? boardName(product, row.slot) : null
      if (product && (!board.product || rename)) {
        insert('product-changed', board.name, row.slot, `${board.name} 读到型号 ${product}${rename ? `，改名为 ${rename}` : ''}`, {
          product, ...(rename ? { name: rename, chips: board.chips.map(chip => ({ die: chip.die, serialPath: chip.serialPath })) } : {}),
        })
      }
      for (const chip of row.chips) {
        const known = board.chips.find(item => item.die === chip.die)
        if (chip.serialPath && known?.serialPath !== chip.serialPath) {
          insert('serial-moved', board.name, row.slot, `${board.name}.${chip.die} 串口 ${known?.serialPath ?? '（无）'} → ${chip.serialPath}`, { die: chip.die, serialPath: chip.serialPath })
        }
        if (chip.downloadUsbPath && known?.downloadUsbPath !== chip.downloadUsbPath) {
          insert('download-moved', board.name, row.slot, `${board.name}.${chip.die} 下载口 ${known?.downloadUsbPath ?? '（无）'} → ${chip.downloadUsbPath}`, { die: chip.die, downloadUsbPath: chip.downloadUsbPath, usbId: chip.usbId })
        }
      }
    }
  }

  /**
   * Apply or reject scan proposals. Applying names each identified serial port's daemon after its board
   * (`<board>-<die>` on multi-chip boards), so serial-mux names follow what the scan proved. Names are worked out
   * from the boards as they stand once every proposal in the batch is applied.
   */
  async resolveProposals(actor: string, ids: string[], decision: 'apply' | 'reject', given: Record<string, string> = {}) {
    const pending = this.db.prepare(`SELECT * FROM proposals WHERE status='pending'`).all().map(toProposal).filter(item => ids.includes(item.id))
    if (!pending.length) throw new BoardError('not-found', '没有待处理的改动建议')
    const names = new Map<string, string>()
    if (decision === 'apply') {
      const taken = new Set(this.boards().map(board => board.name))
      const unique = (wanted: string) => { let name = wanted; for (let n = 2; taken.has(name); n++) name = `${wanted}-${n}`; taken.add(name); return name }
      // Names people give are used as given, so a clash is an error rather than a silent suffix.
      for (const proposal of pending) {
        if (proposal.kind !== 'new-board') continue
        const custom = given[proposal.id]?.trim()
        if (!custom && proposal.change.name) continue
        const name = custom
        if (!name) throw new BoardError('invalid', `槽位 ${proposal.slot} 的新板子要先填板名`)
        if (!BOARD_NAME.test(name)) throw new BoardError('invalid', `板名不合法：${name}（只能用字母、数字、点、横线和下划线）`)
        if (taken.has(name)) throw new BoardError('conflict', `已有板子 ${name}`)
        taken.add(name)
        names.set(proposal.id, name)
      }
      // Renames first, so every proposal for a renamed board is applied under the new name.
      const renamed = new Map<string, string>()
      for (const proposal of pending) {
        if (proposal.kind === 'product-changed' && proposal.change.name && proposal.board) renamed.set(proposal.board, unique(String(proposal.change.name)))
      }
      for (const proposal of pending) {
        names.set(proposal.id, names.get(proposal.id) ?? (proposal.kind === 'new-board' ? unique(String(proposal.change.name)) : renamed.get(proposal.board!) ?? proposal.board!))
      }
    }
    // A rename goes last so the other proposals still find the board under its old name.
    pending.sort((a, b) => Number(a.kind === 'product-changed') - Number(b.kind === 'product-changed'))
    transaction(this.db, () => {
      for (const proposal of pending) {
        if (decision === 'apply') this.applyProposal(proposal, names.get(proposal.id)!)
        this.db.prepare('UPDATE proposals SET status=? WHERE id=?').run(decision === 'apply' ? 'applied' : 'rejected', proposal.id)
        this.record(actor, proposal.board ?? names.get(proposal.id) ?? null, `proposal-${decision}`, proposal.summary, true)
      }
    })
    if (decision === 'reject') return this.changed(null)
    const failures: string[] = []
    for (const name of new Set(names.values())) failures.push(...await this.bindConsoles(name))
    this.changed(null)
    if (failures.length) throw new BoardError('hardware', `建议已应用，但有串口没能启动：${failures.join('；')}`)
  }

  /** Inventory changes only; serial-mux names are set afterwards for the boards as they end up. */
  private applyProposal(proposal: Proposal, name: string) {
    const change = proposal.change
    const seen = this.iso()
    const writeChips = (board: string, chips: ScanRow['chips']) => {
      this.db.prepare('DELETE FROM chips WHERE board=?').run(board)
      for (const chip of chips) {
        this.db.prepare('INSERT INTO chips(board, die, serial_path, download_usb_path, usb_id, last_seen_at) VALUES(?,?,?,?,?,?)')
          .run(board, chip.die, chip.serialPath, chip.downloadUsbPath, chip.usbId, seen)
      }
    }
    switch (proposal.kind) {
      case 'new-board': {
        const product = (change.product as string | null) ?? null
        this.db.prepare(`INSERT INTO boards(name, slot, product, soc, source, last_seen_at) VALUES(?,?,?,?,'scan',?)`).run(name, proposal.slot, product, product ? socOf(product) : null, seen)
        writeChips(name, change.chips as ScanRow['chips'])
        break
      }
      case 'replace-board': {
        const product = String(change.product)
        this.db.prepare(`UPDATE boards SET product=?, soc=?, serial=NULL, base_mac=NULL, source='scan', last_seen_at=?, notes=COALESCE(notes || char(10), '') || ? WHERE name=?`)
          .run(product, socOf(product), seen, `扫描 ${proposal.scanId.slice(0, 8)} 发现换板`, proposal.board)
        writeChips(proposal.board!, change.chips as ScanRow['chips'])
        break
      }
      case 'product-changed':
        this.db.prepare('UPDATE boards SET product=?, soc=?, last_seen_at=? WHERE name=?').run(String(change.product), socOf(String(change.product)), seen, proposal.board)
        if (change.name && name !== proposal.board) this.renameBoard(proposal.board!, name)
        break
      case 'serial-moved':
        this.upsertChip(proposal.board!, String(change.die), { serial_path: change.serialPath, last_seen_at: seen })
        break
      case 'download-moved':
        this.upsertChip(proposal.board!, String(change.die), { download_usb_path: change.downloadUsbPath, usb_id: change.usbId ?? null, last_seen_at: seen })
        break
    }
    if (proposal.board) this.db.prepare('UPDATE boards SET last_seen_at=? WHERE name=?').run(seen, proposal.board)
  }

  /** Chips follow through the foreign key; locks and the queue are carried over by hand. */
  private renameBoard(from: string, to: string) {
    this.db.prepare('UPDATE boards SET name=? WHERE name=?').run(to, from)
    this.db.prepare('UPDATE leases SET board=? WHERE board=?').run(to, from)
    this.db.prepare('UPDATE lease_waiters SET board=? WHERE board=?').run(to, from)
  }

  private upsertChip(board: string, die: string, fields: Record<string, unknown>) {
    this.db.prepare('INSERT INTO chips(board, die) VALUES(?,?) ON CONFLICT(board, die) DO NOTHING').run(board, die)
    for (const [column, value] of Object.entries(fields)) {
      this.db.prepare(`UPDATE chips SET ${column}=? WHERE board=? AND die=?`).run(value as string | null, board, die)
    }
  }
}

/** Names a scan gives: the product read plus the slot. */
const boardName = (product: string, slot: number) => `${product}-slot${slot}`
/** The name earlier scans gave boards whose product they could not read. */
const PLACEHOLDER = /^board-slot\d+(-\d+)?$/

export function socOf(product: string): string | null {
  if (/^k3[_-]/i.test(product)) return 'k3'
  if (/^k1[_-]/i.test(product)) return 'k1'
  return null
}

const str = (value: unknown) => typeof value === 'string' && value ? value : null
const toLease = (row: Row): Lease => ({
  id: String(row.id), board: String(row.board), holder: String(row.holder), purpose: String(row.purpose),
  startedAt: String(row.started_at), status: row.status, endedAt: str(row.ended_at), endReason: str(row.end_reason),
})
const toWaiter = (row: Row): Waiter => ({ id: String(row.id), board: String(row.board), holder: String(row.holder), purpose: String(row.purpose), queuedAt: String(row.queued_at) })
const toChip = (row: Row): Omit<Chip, 'online' | 'gateError'> => ({
  board: String(row.board), die: String(row.die), serialPath: str(row.serial_path), baud: Number(row.baud), alias: str(row.alias),
  downloadUsbPath: str(row.download_usb_path), usbId: str(row.usb_id), lastSeenAt: str(row.last_seen_at),
})
const toAction = (row: Row): Action => ({
  id: Number(row.id), at: String(row.at), actor: String(row.actor), board: str(row.board), kind: String(row.kind),
  detail: str(row.detail), ok: row.ok === 1, message: str(row.message),
})
const toProposal = (row: Row): Proposal => ({
  id: String(row.id), scanId: String(row.scan_id), kind: row.kind, board: str(row.board), slot: row.slot === null ? null : Number(row.slot),
  summary: String(row.summary), change: JSON.parse(String(row.change)), status: row.status,
})
