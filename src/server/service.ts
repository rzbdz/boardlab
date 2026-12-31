/** boardd's authority: inventory, leases, controls and scans. Every hardware action goes through a held lease. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { compareSemver } from '../shared/semver.ts'
import { moduleUpdateOffer } from '../shared/market.ts'
import { HolderError, isHolder, isPerson } from '../shared/holder.ts'
import type {
  Action, Board, BoardDetail, BoardEvent, BoardMode, BoardlabUpdateInfo, Chip, FastbootStatus, Firmware, Lease,
  LocalModulePreview, LockResult, MarketModule, ModuleConfigState, ModuleInfo, ModuleSource, ModuleSyncSettings, ModuleUiFileState, ModuleUpdateItem,
  Proposal, ProposalKind, Scan, ScanRow, SendResult, Slot, State, TargetDetail, TargetSummary, UpdateChannel, UpdatesSummary, UpgradeResult, Waiter,
} from '../shared/types.ts'
import { transaction } from './db.ts'
import { adapterPortName, stageAndContinue, type FastbootRunner, type SerialAdapter, type UsbDevice } from './hardware.ts'
import { Kernel, KernelError, Registry, Router, RunStore, type LeaseClaims, type Provider } from '../kernel/index.ts'
import { builtinProviders, type ConsoleConfig, type DownloadConfig } from './providers/builtin.ts'
import { rowToSlot, slotCapabilities } from './slots.ts'
import { kernelProviders } from './providers/kernel.ts'
import { formatToml, type TomlTable } from './toml.ts'
import { DEFAULT_TIMING, runScan, ScanCancelled, type ScanTiming } from './scan.ts'
import type { ConsoleBackend, ConsoleSession } from './console.ts'
import type { DynamicToolAdapter, McpToolDefinition } from './mcp/types.ts'
import { listModuleFirmware, resolveModuleFirmware } from './modules/firmware.ts'
import { ModuleManager } from './modules/manager.ts'
import type { ModuleRequest } from './modules/request-store.ts'
import { ExternalBridgeError } from './modules/external-bridge.ts'
import { BoardError } from './errors.ts'
export { BoardError } from './errors.ts'
import { defaultRepoRoot, readBuildInfo, readSourceInfo, reconcileBoardlabUpdate, type CurrentBuildInfo, type SourceBuildInfo, type UpdateCheckResult, type UpdateDriver } from './updates.ts'

export interface Hardware {
  usb(): UsbDevice[]
  serialAdapters(): SerialAdapter[]
  fastboot: FastbootRunner
}

export interface ServiceOptions {
  db: DatabaseSync
  console?: () => ConsoleBackend | null
  /** Optional in-process providers (e.g. fake `lab.power@1` providers in tests) registered into the kernel Registry. */
  providers?: Provider[]
  hardware: Hardware
  /** Optional BoardLab self-update driver (real git in production, simulated in preview/tests). */
  updateDriver?: UpdateDriver
  /** Enable preview-only Debug UI tab flag on State. */
  previewDebug?: boolean
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  scanTiming?: ScanTiming
  bootTiming?: BootTiming
  /** Managed directory for installed modules, registry caches, and staging. */
  managedModulesDir?: string | null
  /** boardd state directory, passed to modules for isolated module data. */
  stateDir?: string | null
  /** boardd Unix socket path, passed to modules that call back into local boardd. */
  socketPath?: string | null
  /** Root directory for out-of-process modules, e.g. ~/repo/boardlab-modules */
  modulesDir?: string | null
}

/**
 * A RAM boot hands the port from the boot ROM to FSBL, then to U-Boot: each
 * stage needs time to come up and re-enumerate before the next file goes in.
 * Before that, a power controller's enter-download action answers once its key sequence
 * starts, and the board resets about 2 s later; `fastbootSettleMs` waits that out.
 */
export interface BootTiming { firstMs: number, laterMs: number, waitMs: number, pollMs: number, fastbootSettleMs: number }
/** What `boards boot` and `boards stage` take as a named module firmware rather than a file path. */
const FIRMWARE_NAME = /^[a-z0-9][a-z0-9-]*$/
const BOOT_TIMING: BootTiming = { firstMs: 8_000, laterMs: 3_000, waitMs: 20_000, pollMs: 500, fastbootSettleMs: 6_000 }
/** A kernel FIT is tens of MB. */
const BOOT_STAGE_TIMEOUT_MS = 120_000

const BOARD_NAME = /^[A-Za-z0-9_.-]{1,64}$/
const SCRIPT_LIMIT = 64 * 1024
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g

const NO_CONSOLE_MODULE_ERROR = '没有启用的控制台模块，请先在「模块」中安装并启用控制台模块'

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
  private readonly modulesDir: string | null
  readonly modulesManager: ModuleManager
  private readonly resolveConsole: () => ConsoleBackend | null
  private readonly console: ConsoleBackend
  private readonly updateDriver: UpdateDriver | null
  private moduleAutoSyncActive = false
  private moduleAutoSyncTimer: ReturnType<typeof setInterval> | null = null
  private moduleAutoSyncInFlight = false
  private boardlabUpgrading = false
  /** Lease tokens external modules handed boardd for locks boardd granted, by `board\0holder`. The page acts as the
   * local user and never holds a token; these let it act under its own lock, and go when the lock ends. */
  private readonly externalTokens = new Map<string, string>()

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
      onRequestAudit: ({ action, actor, request }) => {
        const detail = `${request.moduleId}:${request.id}`
        const asker = request.requester ? `（请求方：${request.requester}）` : ''
        if (action === 'answer') this.record(actor, null, 'module-request-answer', detail, true, `已回答：${request.answer ?? ''}${asker}`)
        else if (action === 'withdraw') this.record(actor, null, 'module-request-cancel', detail, true, '已撤回模块请求')
        else this.record(actor, null, 'module-request-cancel', detail, true, `已取消模块请求${asker}`)
      },
    })
    const resolveConsole = options.console ?? (() => this.modulesManager.activeConsoleBackend())
    this.resolveConsole = resolveConsole
    this.console = {
      open: async (alias, token) => {
        const backend = resolveConsole()
        if (!backend) throw new BoardError('invalid', NO_CONSOLE_MODULE_ERROR)
        return backend.open(alias, token)
      },
      gate: async (alias, gate) => {
        const backend = resolveConsole()
        if (!backend) return
        return backend.gate(alias, gate)
      },
      online: (alias) => {
        const backend = resolveConsole()
        return backend ? backend.online(alias) : false
      },
      start: async (adapter, alias) => {
        const backend = resolveConsole()
        if (!backend) throw new BoardError('invalid', NO_CONSOLE_MODULE_ERROR)
        return backend.start(adapter, alias)
      },
      stop: async (alias) => {
        const backend = resolveConsole()
        if (!backend) return
        return backend.stop(alias)
      },
      stopAll: async () => {
        const backend = resolveConsole()
        if (!backend) return []
        return backend.stopAll()
      },
    }
    for (const provider of builtinProviders({
      fastboot: options.hardware.fastboot,
      usb: () => options.hardware.usb(),
      console: this.console,
    })) registry.addProvider(provider)
    for (const provider of options.providers ?? []) registry.addProvider(provider)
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
    this.events.setMaxListeners(100)
  }

  private iso(offset = 0) { return new Date(this.now() + offset).toISOString() }
  private emit(event: BoardEvent) {
    this.events.emit('event', event)
    this.modulesManager?.publishEvent(event)
  }
  private changed(board: string | null) { this.emit({ type: 'changed', board }) }

  // ---------- reads ----------

  state(you: string): State {
    const slots = this.slots()
    const visibleSlots = new Set(slots.map(slot => slot.slot))
    const proposals = this.db.prepare(`SELECT * FROM proposals WHERE status='pending' ORDER BY slot, rowid`).all()
      .map(toProposal)
      .filter(item => item.slot === null || visibleSlots.has(item.slot))
    return {
      boards: this.boards(), slots,
      moduleSync: this.moduleSyncSettings(), updates: this.updatesSummary(),
      ...(this.options.previewDebug ? { previewDebug: true } : {}),
      firmware: this.firmware(),
      proposals,
      scan: this.latestScan(), you, now: this.iso(),
    }
  }

  private isPowerProviderActive(moduleId: string): boolean {
    const provider = this.kernel.registry.provider(moduleId)
    return Boolean(provider && provider.contracts.some(c => c.startsWith('lab.power@')))
  }

  boards(): Board[] {
    const disabledSlots = new Set<number>()
    for (const row of this.db.prepare('SELECT slot, module FROM slots').all()) {
      const modId = str(row.module)
      if (!modId || !this.isPowerProviderActive(modId)) {
        disabledSlots.add(Number(row.slot))
      }
    }
    const chips = this.db.prepare('SELECT * FROM chips ORDER BY board, die').all().map(toChip)
      .map(chip => ({ ...chip, online: !!chip.alias && this.console.online(chip.alias), gateError: chip.alias ? this.gateErrors.get(chip.alias) ?? null : null }))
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

  /** Keep the token an external module returned for a lock boardd granted, so the holder's page can act without it. */
  private rememberExternalToken(board: string, holder: string, token: string | null | undefined): void {
    if (!token) return
    this.forgetExternalTokens(board)
    this.externalTokens.set(`${board}\0${holder}`, token)
  }

  private forgetExternalTokens(board: string): void {
    const prefix = `${board}\0`
    for (const key of [...this.externalTokens.keys()]) if (key.startsWith(prefix)) this.externalTokens.delete(key)
  }

  /**
   * The caller with the token boardd keeps for this external lease, when the caller only names its holder (the page).
   * A caller with its own token keeps it; a holder that is not the current lease holder gets nothing.
   */
  private externalCaller<T extends { holder: string, token?: string | null }>(board: string, caller: T): T {
    if (caller.token) return caller
    const held = this.externalOf(board)?.board.lease
    if (!held || held.holder !== caller.holder) return caller
    const token = this.externalTokens.get(`${board}\0${caller.holder}`)
    return token ? { ...caller, token } : caller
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
    return this.db.prepare('SELECT * FROM slots ORDER BY slot').all()
      .filter(row => {
        const modId = str(row.module)
        return Boolean(modId && this.isPowerProviderActive(modId))
      })
      .map(row => rowToSlot(row as Record<string, unknown>))
  }

  firmware(): Firmware[] {
    return listModuleFirmware(this.modulesManager)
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
    if (!isHolder(holder)) throw new BoardError('invalid', new HolderError(holder).message)
    if (!purpose.trim()) throw new BoardError('invalid', '请写明用途')
    const mode = options.queue ?? 'none'
    const ext = this.externalOf(target)
    if (ext) {
      const res = await this.runExternal(() => ext.bridge.lock(target, holder, purpose, mode, options.signal))
      if (res.lease) this.rememberExternalToken(target, res.lease.holder, res.token)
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
    const ok = caller.token ? hash(caller.token) === held.tokenHash : isPerson(caller.holder) && caller.holder === held.holder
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
      const who = this.externalCaller(target, caller)
      await this.runExternal(() => ext.bridge.unlock(target, who))
      this.forgetExternalTokens(target)
      this.record(caller.holder, target, 'unlock', reason ?? null, true)
      this.changed(target)
      return
    }
    this.unlock(target, caller, reason)
  }

  /** People may take a lock from its holder with a recorded reason; the queue keeps its order. */
  steal(target: string, holder: string, reason: string, purpose = '抢锁'): LockResult {
    if (!isPerson(holder)) throw new BoardError('forbidden', '只有人可以抢锁')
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
    if (!isPerson(holder)) throw new BoardError('forbidden', '只有人可以抢锁')
    if (!reason.trim()) throw new BoardError('invalid', '抢锁必须写明原因')
    const ext = this.externalOf(target)
    if (ext) {
      const problem = this.externalStealProblem(ext.board)
      if (problem) throw problem
      if (ext.board.lease?.holder === holder) throw new BoardError('conflict', '你已经持有这把锁')
      const res = await this.runExternal(() => ext.bridge.steal(target, holder, reason, purpose))
      if (res.lease) this.rememberExternalToken(target, res.lease.holder, res.token)
      this.record(holder, target, 'steal', reason, true)
      this.changed(target)
      return res
    }
    return this.steal(target, holder, reason, purpose)
  }

  /** Why an external board cannot be stolen, or null when its remote permissions allow it. */
  private externalStealProblem(board: Board): BoardError | null {
    const remote = board.remote
    if (!remote) return null
    if (!remote.connected) return new BoardError('forbidden', '远端节点未连接，不能抢锁')
    if (!remote.permissions.control || !remote.permissions.steal) return new BoardError('forbidden', '这块板不支持抢锁')
    return null
  }

  private end(lease: Pick<Lease, 'id'>, status: Lease['status'], reason: string) {
    this.db.prepare('UPDATE leases SET status=?, ended_at=?, end_reason=? WHERE id=?').run(status, this.iso(), reason, lease.id)
  }

  /**
   * Make a board's console input gates follow its lock: on with the lease's gate token while it is held, so only the
   * holder (through boardd or with the gate token) can type, and off while it is free. Runs queue per board and read the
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
        await this.console.gate(chip.alias, gate)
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

  /** Register every board and slot boardd knows about, using `ensureTarget` as the single definition. */
  private hydrateTargets() {
    const visibleBoards = this.boards()
    const visibleSlots = this.slots()
    const activeIds = new Set<string>([
      'kernel',
      ...visibleBoards.map(board => board.name),
      ...visibleSlots.map(slot => slotKey(slot.slot)),
    ])
    for (const target of this.kernel.registry.targets()) {
      if (!activeIds.has(target.id)) this.kernel.registry.removeTarget(target.id)
    }
    for (const board of visibleBoards) this.ensureTarget(board.name)
    for (const slot of visibleSlots) this.ensureTarget(slotKey(slot.slot))
  }

  /** Whether `name` refers to a known board or slot, so read queries do not fabricate unknown targets. */
  private isKnownTarget(name: string): boolean {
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

  private scanModules(): ModuleInfo[] {
    return this.modulesManager.list().filter(m => m.manifest.contracts.some(c => c.startsWith('lab.scan@')))
  }

  private activeScanModule(): ModuleInfo | null {
    return this.scanModules().find(m => m.enabled) ?? null
  }

  scanModuleEnabled(): boolean {
    const scanMods = this.scanModules()
    if (scanMods.some(m => m.enabled)) return true
    if (scanMods.length > 0) return false
    return !this.modulesManager.marketplace
  }

  private assertScanModuleEnabled(): void {
    const scanMods = this.scanModules()
    if (scanMods.some(m => m.enabled)) return
    if (scanMods.length > 0) throw new BoardError('invalid', '扫描模块已禁用，请先在「模块」中启用')
    if (this.modulesManager.marketplace) throw new BoardError('invalid', '未安装扫描模块，请先在「模块市场」安装')
  }

  private bindPowerForSlot(target: string, slotNum: number | null) {
    const registry = this.kernel.registry
    const row = slotNum === null ? null : this.db.prepare('SELECT module FROM slots WHERE slot=?').get(slotNum)
    const wanted = row ? str(row.module) : null
    const active = wanted && this.isPowerProviderActive(wanted) ? wanted : null
    const existing = registry.bindings(target, 'lab.power@1')
    for (const b of existing) {
      if (b.provider.id !== active) registry.unbind(target, 'lab.power@1', b.provider.id)
    }
    if (active && !registry.bindings(target, 'lab.power@1').some(b => b.provider.id === active)) {
      registry.bind(target, 'lab.power@1', active)
    }
  }

  /** Register a target the first time it is used, binding power to its slot's control module and local I/O to builtin. */
  private ensureTarget(target: string) {
    const registry = this.kernel.registry
    const slotMatch = target.match(/^slot:(\d+)$/)
    if (slotMatch) {
      if (!registry.target(target)) registry.addTarget({ id: target, kind: 'slot', names: [target], scope: 'local' })
      this.bindPowerForSlot(target, Number(slotMatch[1]))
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
    const row = this.db.prepare('SELECT slot FROM boards WHERE name=?').get(target)
    if (!row) {
      if (!registry.target(target)) registry.addTarget({ id: target, kind: 'host', names: [target], scope: 'local' })
      return
    }
    if (!registry.target(target)) {
      registry.addTarget({ id: target, kind: 'board', names: [target], scope: 'local', labels: {} })
    }
    this.bindPowerForSlot(target, row.slot === null ? null : Number(row.slot))
    for (const contract of ['lab.console@1', 'lab.download@1']) {
      if (!registry.bindings(target, contract).length) registry.bind(target, contract, 'local')
    }
  }

  private invoke<T>(target: string, contract: string, method: string, config: unknown, caller: { holder: string, token?: string | null }, input: Record<string, unknown> = {}): Promise<T> {
    this.ensureTarget(target)
    return this.kernel.router.invoke({ target, contract, method, input, config, caller }) as Promise<T>
  }

  // ---------- controls ----------

  private slotOf(target: string): Slot {
    const match = target.match(/^slot:(\d+)$/)
    let slotNum: number | null
    if (match) {
      slotNum = Number(match[1])
    } else {
      const boardRow = this.db.prepare('SELECT slot FROM boards WHERE name=?').get(target)
      if (!boardRow) throw new BoardError('not-found', `没有板子 ${target}`)
      slotNum = boardRow.slot === null ? null : Number(boardRow.slot)
    }
    if (slotNum === null) throw new BoardError('invalid', `${target} 没有对应的控制槽位`)
    const row = this.db.prepare('SELECT * FROM slots WHERE slot=?').get(slotNum)
    if (!row) throw new BoardError('not-found', `没有槽位 ${slotNum}`)
    const moduleId = str(row.module)
    if (!moduleId || !this.isPowerProviderActive(moduleId)) {
      throw new BoardError('invalid', `槽位 ${slotNum} 的控制模块 ${moduleId ?? '未知'} 没有安装或没有启用`)
    }
    return rowToSlot(row as Record<string, unknown>)
  }

  /** `settle: false` returns as soon as the power provider answers, for a caller that waits and listens on its own. */
  private async control(target: string, caller: { holder: string, token?: string | null }, kind: 'reset' | 'fastboot', settle = true) {
    const lease = this.authorize(target, caller)
    const board = target.startsWith('slot:') ? null : target
    const slot = this.slotOf(target)
    if (kind === 'fastboot' && !slot.canFastboot) {
      throw new BoardError('invalid', `槽位 ${slot.slot} 只能复位`)
    }
    if (kind === 'reset' && !slot.canReset) {
      throw new BoardError('invalid', `槽位 ${slot.slot} 没有复位配置`)
    }
    const detail = slot.label ? `槽位 ${slot.slot}（${slot.label}）` : `槽位 ${slot.slot}`
    const settleMs = kind === 'fastboot' && settle ? (this.options.bootTiming ?? BOOT_TIMING).fastbootSettleMs : 0
    const modConf = this.modulesManager.get(slot.module) ? this.modulesManager.getConfig(slot.module) : {}
    const config = {
      ...modConf,
      ...slot.config,
      slot: { slot: slot.slot, label: slot.label, ...slot.config },
      board,
      settleMs,
    }
    let message: string | null = null
    try {
      const answer = await this.invoke<{ message?: string | null }>(
        target,
        'lab.power@1',
        kind === 'reset' ? 'reset' : 'enter-download',
        config,
        caller,
      )
      message = answer?.message ?? null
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
      await this.runExternal(() => ext.bridge.reset(target, this.externalCaller(target, caller)))
      this.record(caller.holder, target, 'reset', `远端 ${ext.board.remote?.peerLabel ?? ext.bridge.moduleId}`, true)
      this.changed(target)
      return
    }
    return this.control(target, caller, 'reset')
  }

  async fastboot(target: string, caller: { holder: string, token?: string | null }) {
    const ext = this.externalOf(target)
    if (ext) {
      await this.runExternal(() => ext.bridge.fastboot(target, this.externalCaller(target, caller)))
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
    const config = this.downloadConfig()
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
        const output = await this.runExternal(() => ext.bridge.fastbootCommand(board, this.externalCaller(board, caller), input))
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
    const config = this.downloadConfig()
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
      if (!isAbsolute(path)) throw new BoardError('invalid', `镜像文件要用绝对路径或已启用模块提供的固件名：${path}`)
      let data: Buffer
      try { data = readFileSync(path) } catch { throw new BoardError('invalid', `读不到镜像文件：${path}`) }
      if (!data.length) throw new BoardError('invalid', `镜像文件是空的：${path}`)
      return { path, sha256: createHash('sha256').update(data).digest('hex'), name: basename(path) }
    }
    const resolved = resolveLocalFile(input.file)
    const ext = this.externalOf(board)
    if (ext) {
      try {
        const output = await this.runExternal(() => ext.bridge.flash(board, this.externalCaller(board, caller), {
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
    const config = this.downloadConfig()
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
    if (!chip.alias) throw new BoardError('invalid', `${board}.${chip.die} 没有登记串口`)
    if (!this.resolveConsole()) throw new BoardError('invalid', NO_CONSOLE_MODULE_ERROR)
    if (!chip.online) throw new BoardError('invalid', `${board}.${chip.die} 的串口 ${chip.alias} 没有绑定设备，无法使用`)
    return chip
  }

  /** Read-only console stream. Returns the session's history; the caller closes the session when done. */
  async openConsole(board: string, die?: string): Promise<ConsoleSession> {
    const ext = this.externalOf(board)
    if (ext) return this.runExternal(() => ext.bridge.openConsole(board, die))
    const chip = this.chip(board, die)
    const config: ConsoleConfig = { kind: 'local', alias: chip.alias!, gateToken: null }
    return this.invoke<ConsoleSession>(board, 'lab.console@1', 'open', config, { holder: 'boardd' }, { history: true })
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
      const res = await this.runExternal(() => ext.bridge.send(board, this.externalCaller(board, caller), input))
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
    const config: ConsoleConfig = { kind: 'local', alias: chip.alias!, gateToken: this.heldLease(board)?.gateToken ?? null }
    const session = await this.invoke<ConsoleSession>(board, 'lab.console@1', 'open', config, caller, { history: false })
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
        const output = await this.runExternal(() => ext.bridge.stage(board, this.externalCaller(board, caller), { die: input.die, firmware: input.firmware, file }))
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
    const config = this.downloadConfig()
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
    // When only a single non-firmware file (e.g. kernel Image.itb) is given, auto-prepend fsbl + u-boot-opensbi
    // whenever enabled modules provide both unambiguously for the target's SoC.
    if (rawFiles.length === 1 && !FIRMWARE_NAME.test(rawFiles[0]!)) {
      const avail = this.firmware().filter(item => !target.soc || item.soc === target.soc)
      const fsbls = avail.filter(item => item.purpose === 'fsbl')
      const uboots = avail.filter(item => item.purpose === 'u-boot-opensbi')
      const unambiguous = (items: Firmware[]) =>
        items.length > 0 && (Boolean(target.soc) || new Set(items.map(i => i.soc)).size <= 1)
      if (unambiguous(fsbls) && unambiguous(uboots)) {
        rawFiles = ['fsbl', 'u-boot-opensbi', rawFiles[0]!]
      }
    }
    // A bare name resolves to firmware provided by an enabled module; anything else is a file on this machine.
    const files = rawFiles.map(path => {
      if (FIRMWARE_NAME.test(path)) { const firmware = this.verifiedFirmware(path, target.soc); return { path: firmware.path, sha256: firmware.sha256, name: basename(firmware.path) } }
      if (!isAbsolute(path)) throw new BoardError('invalid', `启动文件要用绝对路径或已启用模块提供的固件名：${path}`)
      let data: Buffer
      try { data = readFileSync(path) } catch { throw new BoardError('invalid', `读不到启动文件：${path}`) }
      if (!data.length) throw new BoardError('invalid', `启动文件是空的：${path}`)
      return { path, sha256: createHash('sha256').update(data).digest('hex'), name: basename(path) }
    })
    const ext = this.externalOf(board)
    if (ext) {
      try {
        const output = await this.runExternal(() => ext.bridge.boot(board, this.externalCaller(board, caller), { die: input.die, files }))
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
    const config = this.downloadConfig()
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

  private downloadConfig(): DownloadConfig {
    return { kind: 'local' }
  }

  /** Resolve a firmware file by purpose from enabled firmware and scan modules. */
  private verifiedFirmware(purpose: string, soc: string | null): Firmware {
    return resolveModuleFirmware(this.modulesManager, purpose, soc, (code, message) => {
      throw new BoardError(code, message)
    })
  }

  // ---------- settings & modules ----------

  private setting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    return row ? String(row.value) : null
  }

  private setSetting(key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key=?').run(key)
    else this.db.prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
  }

  /** The workbench frontend the person chose in settings, overriding `--frontend` until it is unavailable. */
  frontendSelection(): string | null {
    return this.setting('frontend.selected')
  }

  setFrontendSelection(actor: string, id: string | null): void {
    const next = id && id.trim() ? id.trim() : null
    if (next === this.frontendSelection()) return
    this.setSetting('frontend.selected', next)
    this.record(actor, null, 'frontend-select', next ?? '', true, next ? `选择前端：${next}` : '恢复默认前端')
    this.changed(null)
  }

  /** A disabled or uninstalled module no longer provides the frontend it was chosen for. */
  private forgetFrontendSelection(id: string): void {
    if (this.frontendSelection() !== id) return
    this.setSetting('frontend.selected', null)
    this.changed(null)
  }

  modules(): ModuleInfo[] {
    return this.modulesManager.list()
  }

  module(id: string): ModuleInfo {
    const mod = this.modulesManager.get(id)
    if (!mod) throw new BoardError('not-found', `没有找到模块：${id}`)
    return mod
  }

  pendingModuleRequests(actor: string): ModuleRequest[] {
    return this.modulesManager.requests.pending(actor)
  }

  answerModuleRequest(actor: string, id: string, answer: string): ModuleRequest {
    return this.modulesManager.requests.answer(actor, id, answer)
  }

  cancelModuleRequest(actor: string, id: string): ModuleRequest {
    return this.modulesManager.requests.cancelAsUser(actor, id)
  }

  private passwordKeysFor(mod: ModuleInfo): string[] {
    return (mod.manifest.ui?.fields ?? []).filter(f => f.type === 'password').map(f => f.key)
  }

  moduleConfig(id: string): ModuleConfigState {
    const mod = this.module(id)
    const conf = { ...this.modulesManager.getConfig(id) }
    const passwordKeys = this.passwordKeysFor(mod)
    if (!passwordKeys.length) return { id, config: conf }
    const secretsSet: string[] = []
    for (const key of passwordKeys) {
      const value = conf[key]
      if (typeof value === 'string' && value.length > 0) secretsSet.push(key)
      delete conf[key]
    }
    return { id, config: conf, secretsSet }
  }

  saveModuleConfig(actor: string, id: string, patch: Record<string, unknown>): ModuleConfigState {
    const mod = this.module(id)
    const current = this.modulesManager.getConfig(id)
    const passwordKeys = new Set(this.passwordKeysFor(mod))
    const updated: Record<string, unknown> = { ...current }
    for (const [key, value] of Object.entries(patch)) {
      if (passwordKeys.has(key)) {
        if (typeof value === 'string' && value.length > 0) updated[key] = value
      } else {
        updated[key] = value
      }
    }
    this.modulesManager.saveConfig(id, updated)
    this.record(actor, null, 'module-config', id, true, '已更新模块配置')
    this.changed(null)
    return this.moduleConfig(id)
  }

  toggleModule(actor: string, id: string, enabled?: boolean): ModuleInfo {
    const res = this.modulesManager.toggle(id, enabled)
    if (!res) this.forgetFrontendSelection(id)
    this.hydrateTargets()
    this.record(actor, null, res ? 'module-enable' : 'module-disable', id, true, res ? '已启用模块' : '已禁用模块')
    this.changed(null)
    return this.module(id)
  }

  async runModuleAction(actor: string, id: string, action: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const mod = this.module(id)
    try { this.modulesManager.assertAction(id, action) } catch (err) { throw new BoardError('invalid', (err as Error).message) }
    const config = { ...this.modulesManager.getConfig(id), ...params }
    try {
      const result = await this.modulesManager.runAction(id, action, { config, ...params }) as any
      if (mod.manifest.contracts.some(c => c.startsWith('lab.power@')) && result && typeof result === 'object' && Array.isArray(result.slots)) {
        const conflicts: number[] = []
        const keep: number[] = []
        transaction(this.db, () => {
          for (const entry of result.slots as Array<Record<string, unknown>>) {
            if (!entry || typeof entry !== 'object') continue
            const slotNum = Number(entry.slot)
            if (!Number.isInteger(slotNum) || slotNum < 0) continue
            const existing = this.db.prepare('SELECT module FROM slots WHERE slot=?').get(slotNum)
            if (existing && str(existing.module) && str(existing.module) !== id) {
              conflicts.push(slotNum)
              continue
            }
            const device = typeof entry.device === 'string' && entry.device.trim() ? entry.device.trim() : null
            const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : null
            const slotConfig: Record<string, string> = {}
            for (const [k, v] of Object.entries(entry)) {
              if (k === 'slot' || k === 'device' || k === 'label') continue
              if (typeof v === 'string' && v.trim()) slotConfig[k] = v.trim()
            }
            this.db.prepare(`INSERT INTO slots(slot, module, label, config, device, confirmed_at) VALUES(?,?,?,?,?,?)
              ON CONFLICT(slot) DO UPDATE SET module=excluded.module, label=excluded.label, config=excluded.config, device=excluded.device, confirmed_at=excluded.confirmed_at`)
              .run(slotNum, id, label, JSON.stringify(slotConfig), device, this.iso())
            keep.push(slotNum)
          }
          if (keep.length > 0) {
            this.db.prepare(`DELETE FROM slots WHERE module=? AND slot NOT IN (${keep.map(() => '?').join(',')}) AND slot NOT IN (SELECT slot FROM boards WHERE slot IS NOT NULL)`)
              .run(id, ...keep)
          } else {
            this.db.prepare(`DELETE FROM slots WHERE module=? AND slot NOT IN (SELECT slot FROM boards WHERE slot IS NOT NULL)`).run(id)
          }
        })
        this.hydrateTargets()
        if (conflicts.length > 0) result.conflicts = conflicts
      }
      this.record(actor, null, 'module-action', `${id}:${action}`, true)
      this.changed(null)
      return result
    } catch (err) {
      this.record(actor, null, 'module-action', `${id}:${action}`, false, (err as Error).message)
      throw new BoardError('hardware', (err as Error).message)
    }
  }

  /** Run the `discover` action on every enabled control module whose required config fields are set. */
  async discoverControlSlots(actor: string): Promise<void> {
    for (const mod of this.modulesManager.list()) {
      if (!mod.enabled) continue
      if (!mod.manifest.contracts.some(c => c.startsWith('lab.power@'))) continue
      const actions = mod.actions ?? mod.manifest.ui?.actions ?? []
      if (!actions.some(a => a.id === 'discover')) continue
      const conf = this.modulesManager.getConfig(mod.manifest.id)
      const requiredFields = (mod.manifest.ui?.fields ?? []).filter(f => f.required)
      const configured = requiredFields.every(f => {
        const val = conf[f.key]
        return typeof val === 'string' ? val.trim().length > 0 : val !== undefined && val !== null
      })
      if (!configured) continue
      await this.runModuleAction(actor, mod.manifest.id, 'discover').catch(() => {})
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

  private currentBuildInfo(): CurrentBuildInfo {
    if (this.updateDriver) return this.updateDriver.current()
    return readBuildInfo(defaultRepoRoot())
  }

  private sourceBuildInfo(running: CurrentBuildInfo): SourceBuildInfo {
    if (this.updateDriver?.source) return this.updateDriver.source()
    if (this.updateDriver) return { commit: running.commit, shortCommit: running.shortCommit, tag: running.tag }
    return readSourceInfo(defaultRepoRoot())
  }

  private upgradeBlockReason(): string | null {
    // `boards()` hides boards whose control module is disabled. Their leases
    // still belong to the lab and must block a restart until explicitly released.
    const lockedBoards = this.db.prepare(`
      SELECT board, holder FROM leases WHERE status='held' ORDER BY board
    `).all().map(row => ({ name: String(row.board), holder: String(row.holder) }))
    if (lockedBoards.length > 0) {
      const names = lockedBoards.map(b => `${b.name}（${b.holder}）`).join('、')
      return `当前有 ${lockedBoards.length} 块板子持锁中（${names}）`
    }
    if (this.latestScan()?.status === 'running') {
      return '当前正在执行扫描'
    }
    return null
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
      const bound = moduleUpdateOffer(entry.sources, mod.sourceId, currentVersion)
      if (!bound) continue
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
    const running = this.currentBuildInfo()
    const source = this.sourceBuildInfo(running)
    const cached = this.cachedBoardlabCheck()
    const ignoredMap = this.ignoredBoardlabMap()
    const boardlab = reconcileBoardlabUpdate({
      channel,
      running,
      source,
      cached,
      ignoredVersion: ignoredMap[channel] ?? null,
      upgrading: this.boardlabUpgrading,
    })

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
    const blocked = this.upgradeBlockReason()
    if (blocked) {
      throw new BoardError('conflict', `${blocked}，请全部放锁或等待扫描结束后再升级`)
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

    const preSummary = this.updatesSummary().boardlab
    const isLocalDeploy = preSummary.channel === channel && preSummary.status === 'undeployed'

    this.boardlabUpgrading = true
    this.changed(null)
    try {
      const targetRef = isLocalDeploy
        ? (preSummary.sourceCommit ?? preSummary.latestVersion)
        : (await this.updateDriver.check(channel)).latestVersion
      const res = await this.updateDriver.upgrade(channel, targetRef, {
        canRestart: () => this.upgradeBlockReason(),
      })
      const ignored = this.ignoredBoardlabMap()
      delete ignored[channel]
      this.setIgnoredBoardlabMap(ignored)
      if (!res.deployOnly) {
        const postCheck = await this.updateDriver.check(channel).catch(() => null)
        if (postCheck) this.saveCachedBoardlabCheck(postCheck)
        else this.setSetting('update.cached_check', null)
      }
      const suffix = res.deployOnly ? `${channel}, 部署` : channel
      this.record(actor, null, 'boardlab-upgrade', `${res.fromVersion} → ${res.toVersion} (${suffix})`, true, res.message)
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
      this.forgetFrontendSelection(id)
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
      callTool: (fullName, args, caller, signal) => {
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
            }, signal)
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

  /**
   * Create or update a slot owned by an active `lab.power@1` control module.
   */
  saveSlot(actor: string, input: { slot: number, module: string, label?: string | null, config: Record<string, string> }): Slot {
    const slot = input.slot
    if (!Number.isInteger(slot) || slot < 0 || slot > 9999) throw new BoardError('invalid', `槽位号不合法：${slot}`)
    const moduleId = typeof input.module === 'string' ? input.module.trim() : ''
    if (!moduleId || !this.isPowerProviderActive(moduleId)) {
      throw new BoardError('invalid', `控制模块 ${moduleId || '未知'} 没有安装或没有启用`)
    }
    const label = input.label?.trim() || null
    if (label && label.length > 60) throw new BoardError('invalid', '名称太长（最多 60 个字符）')
    const normalized: Record<string, string> = {}
    for (const [rawKey, rawVal] of Object.entries(input.config ?? {})) {
      const key = rawKey.trim()
      if (!key || typeof rawVal !== 'string') continue
      const val = rawVal.replace(/\r\n/g, '\n')
      if (val.length > SCRIPT_LIMIT) throw new BoardError('invalid', `配置项 ${key} 太长（最多 64 KB）`)
      if (val.trim()) normalized[key] = val
    }
    const caps = slotCapabilities(normalized)
    if (!caps.canReset) throw new BoardError('invalid', '槽位必须包含复位配置')
    const existing = this.db.prepare('SELECT module FROM slots WHERE slot=?').get(slot)
    const existingMod = existing ? str(existing.module) : null
    if (existingMod && existingMod !== moduleId) {
      throw new BoardError('conflict', `槽位 ${slot} 已被模块 ${existingMod} 占用，请换一个槽位号`)
    }
    this.db.prepare(`INSERT INTO slots(slot, module, label, config, confirmed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(slot) DO UPDATE SET module=excluded.module, label=excluded.label, config=excluded.config, confirmed_at=excluded.confirmed_at`)
      .run(slot, moduleId, label, JSON.stringify(normalized), this.iso())
    this.ensureTarget(slotKey(slot))
    this.record(actor, null, 'slot-save', `槽位 ${slot}${label ? `（${label}）` : ''}${caps.canFastboot ? '' : '，只能复位'}`, true)
    this.changed(null)
    return this.slots().find(item => item.slot === slot)!
  }

  removeSlot(actor: string, slot: number): void {
    const row = this.db.prepare('SELECT slot FROM slots WHERE slot=?').get(slot)
    if (!row) throw new BoardError('not-found', `没有槽位 ${slot}`)
    const board = this.db.prepare('SELECT name FROM boards WHERE slot=?').get(slot)
    if (board) throw new BoardError('conflict', `槽位 ${slot} 上还有板子 ${board.name}，先移除板子`)
    if (this.heldLease(slotKey(slot))) throw new BoardError('locked', `槽位 ${slot} 正被使用`)
    this.db.prepare('DELETE FROM slots WHERE slot=?').run(slot)
    this.kernel.registry.removeTarget(slotKey(slot))
    this.record(actor, null, 'slot-remove', `槽位 ${slot}`, true)
    this.changed(null)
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

  async removeBoard(actor: string, name: string) {
    const board = this.board(name)
    if (board.lease) throw new BoardError('locked', `${name} 正被 ${board.lease.holder} 使用`)
    if (board.remote) {
      const ext = this.externalOf(name)
      if (!ext) throw new BoardError('not-found', `没有这块板：${name}`)
      try {
        await this.runExternal(() => ext.bridge.remove(name, actor))
      } catch (err) {
        if (err instanceof BoardError && err.code === 'not-found') {
          throw new BoardError('invalid', `模块 ${board.remote.moduleId} 不支持移除板子`)
        }
        throw err
      }
      this.record(actor, name, 'remove', `远端 ${board.remote.peerLabel || board.remote.moduleId}`, true)
      this.changed(name)
      return
    }
    this.db.prepare('DELETE FROM boards WHERE name=?').run(name)
    this.kernel.registry.removeTarget(name)
    this.record(actor, name, 'remove', null, true)
    this.changed(name)
  }

  exportToml(): string {
    const boards: TomlTable = {}
    // Remote-module boards are dynamic, not kept by hand.
    for (const board of this.boards().filter(item => !item.remote)) {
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
   * table is refreshed from enabled power modules first; if discovery cannot be read, the stored slots are used.
   */
  private effectiveScanTiming(): ScanTiming {
    const base: ScanTiming = { ...DEFAULT_TIMING, ...(this.options.scanTiming ?? {}) }
    const mod = this.activeScanModule()
    if (!mod) return base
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
    await this.discoverControlSlots(holder)
    const known = this.slots()
    let scope = input.slots?.length ? input.slots : known.map(slot => slot.slot)
    if (input.boards?.length) scope = input.boards.map(name => this.slotOf(name).slot)
    scope = [...new Set(scope)].sort((a, b) => a - b)
    for (const slot of scope) {
      const found = known.find(item => item.slot === slot)
      if (!found) throw new BoardError('not-found', `没有槽位 ${slot}`)
      if (!found.canFastboot && !found.canReset) throw new BoardError('invalid', `槽位 ${slot} 既不能复位也不能 fastboot`)
    }
    if (!scope.length) throw new BoardError('invalid', '没有可扫描的槽位')
    const targets = scope.map(slot => {
      const board = this.db.prepare('SELECT name FROM boards WHERE slot=?').get(slot)
      return { slot, board: board ? String(board.name) : null, target: board ? String(board.name) : slotKey(slot) }
    })

    const id = randomUUID()
    const tokens = transaction(this.db, () => {
      // A scan stops every console daemon and switches boards around, so anyone holding any board, the scanner included, rules it out.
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
    if (this.firmware().some(item => item.soc === 'k3' && item.purpose === 'minor-board-info')) {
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
        stopConsoles: () => this.console.stopAll(),
        listen: async adapter => { const alias = await this.console.start(adapter, `port-${adapterPortName(adapter, hw.serialAdapters())}`); listeners.add(alias); return alias },
        watch: async (alias, onData) => {
          const session = await this.console.open(alias)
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
        try { await this.console.stop(alias) } catch (error) { report.step(null, 'console', `没能停掉临时监听 ${alias}：${(error as Error).message}`) }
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
    if (!this.resolveConsole() || this.scanAbort) return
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
    if (!board || board.remote) return []
    const failures: string[] = []
    const wanted = new Set<string>()
    for (const chip of board.chips) {
      if (!chip.serialPath) continue
      const alias = board.chips.length > 1 ? `${name}-${chip.die}` : name
      wanted.add(alias)
      if (chip.alias !== alias) this.db.prepare('UPDATE chips SET alias=? WHERE board=? AND die=?').run(alias, name, chip.die)
      const adapter = adapters.find(item => item.link === chip.serialPath)
      if (!adapter) continue
      try { await this.console.start(adapter, alias) }
      catch (error) {
        const message = `${name}.${chip.die} 的串口 ${alias} 没能启动：${(error as Error).message}`
        failures.push(message)
        this.record('boardd', name, 'console-restore', alias, false, message)
      }
    }
    for (const chip of board.chips) {
      if (!chip.alias || wanted.has(chip.alias)) continue
      try { await this.console.stop(chip.alias) } catch {}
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
   * (`<board>-<die>` on multi-chip boards), so console alias names follow what the scan proved. Names are worked out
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

  /** Inventory changes only; console alias names are set afterwards for the boards as they end up. */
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
