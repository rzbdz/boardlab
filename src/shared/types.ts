/** Wire types shared by boardd, the CLI, the web UI and the DSH plugin. */

export type LeaseStatus = 'held' | 'released' | 'stolen'
export type BoardMode = 'unknown' | 'normal' | 'resetting' | 'fastboot'
export type BoardSource = 'import' | 'scan' | 'manual' | 'remote'

export interface Lease {
  id: string
  board: string
  holder: string
  purpose: string
  startedAt: string
  status: LeaseStatus
  endedAt: string | null
  endReason: string | null
}

export interface Waiter { id: string, board: string, holder: string, purpose: string, queuedAt: string }

export interface Chip {
  board: string
  die: string
  serialPath: string | null
  baud: number
  alias: string | null
  downloadUsbPath: string | null
  usbId: string | null
  lastSeenAt: string | null
  /** Console backend has a daemon for the alias with a device bound; consoles and input need it. */
  online: boolean
  /** Why this port's console input gate does not follow the board's lock, when it does not. */
  gateError: string | null
}

export interface Board {
  name: string
  slot: number | null
  serial: string | null
  product: string | null
  baseMac: string | null
  soc: string | null
  notes: string | null
  source: BoardSource
  mode: BoardMode
  chips: Chip[]
  lease: Lease | null
  waiters: Waiter[]
  lastSeenAt: string | null
  /** Set for a board mounted from an external module (e.g. peer-to-peer remote board). */
  remote?: BoardRemote | null
}

export interface BoardRemotePermissions {
  consoleRead: boolean
  control: boolean
  ramBoot: boolean
  flash: boolean
  steal: boolean
}

export interface BoardRemote {
  moduleId: string
  peerId: string
  peerLabel: string
  remoteBoard: string
  remoteSlot: number | null
  connected: boolean
  canReset: boolean
  canFastboot: boolean
  permissions: BoardRemotePermissions
}

export interface FastbootStatus {
  board: string
  die: string
  present: boolean
  usbPath: string | null
  usbId: string | null
  serial: string | null
  product: string | null
}

/**
 * A control slot owned by a control module (`lab.power@1`).
 * Capability rule: `canReset` is true when `config` has a non-empty trimmed string value under any key starting with
 * `reset`; `canFastboot` is true when `config` has a non-empty trimmed string value under any key starting with
 * `fastboot`.
 */
export interface Slot {
  slot: number
  module: string
  label: string | null
  config: Record<string, string>
  device: string | null
  confirmedAt: string | null
  canReset: boolean
  canFastboot: boolean
}

export interface Action {
  id: number
  at: string
  actor: string
  board: string | null
  kind: string
  detail: string | null
  ok: boolean
  message: string | null
}

/** A firmware file provided by an enabled module (e.g. a firmware or scan module). */
export interface Firmware { soc: string, purpose: string, path: string, sha256: string, note: string | null }

export type ScanStatus = 'running' | 'done' | 'failed' | 'cancelled'
export interface ScanStep { seq: number, at: string, slot: number | null, kind: string, summary: string, data: unknown }
export interface ScanRow {
  slot: number
  board: string | null
  chips: Array<{ die: string, serialPath: string | null, downloadUsbPath: string | null, usbId: string | null, product: string | null, pending: boolean }>
  flags: string[]
}
export interface Scan {
  id: string
  holder: string
  scope: number[]
  status: ScanStatus
  startedAt: string
  finishedAt: string | null
  message: string | null
  steps: ScanStep[]
  result: ScanRow[]
}

export type ProposalKind = 'new-board' | 'replace-board' | 'serial-moved' | 'download-moved' | 'product-changed' | 'slot-empty'
export interface Proposal {
  id: string
  scanId: string
  kind: ProposalKind
  board: string | null
  slot: number | null
  summary: string
  change: Record<string, unknown>
  status: 'pending' | 'applied' | 'rejected'
}

export type UpdateChannel = 'stable' | 'preview'

export type BoardlabUpdateStatus =
  | 'up-to-date'
  | 'undeployed'
  | 'update-available'
  | 'no-tags'
  | 'ahead'
  | 'error'
  | 'unknown'

export interface BoardlabUpdateInfo {
  channel: UpdateChannel
  currentVersion: string
  currentCommit: string | null
  currentTag: string | null
  /** Build identity of the currently running boardd process (snapshotted at startup). */
  runningVersion: string
  runningCommit: string | null
  runningTag: string | null
  builtAt: string | null
  /** Current local git checkout HEAD identity. */
  sourceCommit: string | null
  sourceTag: string | null
  latestVersion: string | null
  latestCommit: string | null
  latestSummary: string | null
  behindCount: number | null
  status: BoardlabUpdateStatus
  updateAvailable: boolean
  ignored: boolean
  ignoredVersion: string | null
  checkedAt: string | null
  error: string | null
  upgrading: boolean
}

export interface ModuleUpdateItem {
  id: string
  name: string
  currentVersion: string
  latestVersion: string
  sourceId: string
  sourceName: string
  ignored: boolean
}

export interface UpdatesSummary {
  boardlab: BoardlabUpdateInfo
  modules: ModuleUpdateItem[]
  pendingModuleCount: number
  hasBoardlabUpdate: boolean
}

export interface UpgradeResult {
  ok: boolean
  channel: UpdateChannel
  fromVersion: string
  toVersion: string
  deployOnly?: boolean
  restartScheduled: boolean
  message: string
}

export interface ModuleSyncSettings {
  enabled: boolean
  intervalMinutes: number
  lastAutoSyncAt: string | null
  lastAutoSyncOk: boolean | null
  lastAutoSyncMessage: string | null
}

export interface State {
  boards: Board[]
  slots: Slot[]
  moduleSync: ModuleSyncSettings
  updates: UpdatesSummary
  /** Only true in the offline preview server (`pnpm run preview`) to expose the Debug sidebar tab. */
  previewDebug?: boolean
  firmware: Firmware[]
  proposals: Proposal[]
  scan: Scan | null
  you: string
  now: string
}

export interface BoardDetail { board: Board, actions: Action[], leases: Lease[] }
export interface HistoryResponse { actions: Action[], leases: Lease[], scans: Scan[], hasMore?: boolean }

export interface TargetSummary {
  id: string
  kind: string
  names: string[]
  scope: string
  labels: Record<string, string>
}

export interface TargetBinding {
  contract: string
  provider: string
  priority: number
  prefer: boolean
}

export interface TargetDetail extends TargetSummary {
  bindings: TargetBinding[]
}

export interface ModuleUiNavTab {
  key: string
  label: string
  subtitle?: string
  icon?: string
  order?: number
  when?: 'hasSlots' | 'always'
  /** Optional relative HTML path served by the module (e.g. "ui/index.html") for custom tab views. */
  entry?: string
  /** Set to "full" for edge-to-edge full-viewport workbenches (e.g. serial console). */
  layout?: 'default' | 'full'
}

export interface ModuleUiConsoleView {
  /** Tab label shown inside a board's sheet (default: "控制台"). */
  label?: string
  /** Relative HTML path served from the module's ui/ directory (e.g. "ui/index.html"). */
  entry: string
}

export interface ModuleUiFile {
  key: string
  soc?: string
  label: string
  description?: string
  defaultPath: string
  accept?: string
  maxSizeMb?: number
}

export interface ModuleUiFileState {
  key: string
  label: string
  description?: string
  accept?: string
  maxSizeMb?: number
  isCustom: boolean
  filename: string
  size: number | null
  sha256: string | null
  updatedAt?: string | null
}

export interface ModuleUiAction {
  id: string
  label: string
  description?: string
  danger?: boolean
}

export interface ModuleMcpTool {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  requiresLock?: boolean
}

/** A workbench frontend boardd offers in `GET /api/frontends`. */
export interface FrontendListing {
  id: string
  name: string
  /** The page boardd bundles. */
  builtin: boolean
  version: 1 | 2
  /** Version 2: the entry module, relative to the workbench root and with `?v=<module version>`. */
  entry?: string
  /** Version 2: the style sheets, like `entry`. */
  styles?: string[]
}

export interface FrontendsResponse {
  frontends: FrontendListing[]
  /** The frontend `boards serve --frontend` selects, whether or not it can be opened; null without one. */
  default: string | null
}

export interface ModuleManifest {
  id: string
  name: string
  category: string
  version: string
  description?: string
  entry: string
  contracts: string[]
  /**
   * Optional generic capabilities declared by the module (e.g. ["external-boards"], ["console-backend"]). An
   * `external-boards` module may add "lease-tokens" to let boardd keep the lease tokens of people's leases.
   */
  capabilities?: string[]
  /** Optional mutual-exclusion group name; at most one enabled module may hold a given group. */
  exclusiveGroup?: string
  /** Optional MCP tools exposed by this module when enabled. */
  mcp?: {
    tools?: ModuleMcpTool[]
  }
  ui?: {
    title: string
    description?: string
    editMode?: boolean
    navTabs?: ModuleUiNavTab[]
    /**
     * A workbench frontend (docs/frontend.md), paths relative to the module's ui directory: version 1 a page of its own
     * with an HTML entry, version 2 a JavaScript module overriding parts of the bundled page, with optional style sheets.
     */
    frontend?: { version: 1, entry: string } | { version: 2, entry: string, styles?: string[] }
    consoleView?: ModuleUiConsoleView
    files?: ModuleUiFile[]
    fields?: Array<{
      key: string
      label: string
      type: 'string' | 'password' | 'number' | 'boolean' | 'text'
      description?: string
      placeholder?: string
      required?: boolean
      optional?: boolean
      default?: unknown
    }>
    actions?: ModuleUiAction[]
  }
}

export interface ModuleInfo {
  manifest: ModuleManifest
  dir: string
  enabled: boolean
  running: boolean
  pid: number | null
  status: 'active' | 'disabled' | 'error' | 'starting'
  /** Why the module's process ended or could not be started; set only with status `error`. */
  error?: string
  sourceId?: string | null
  sourceName?: string | null
  installKind?: 'registry' | 'local-link' | 'local-copy' | 'legacy'
  installedVersion?: string | null
  sha256?: string | null
  files?: ModuleUiFileState[]
  /** Optional runtime-computed actions emitted by the module (overrides manifest.ui.actions when set). */
  actions?: ModuleUiAction[]
  /** Optional MCP tools currently exposed by this module when enabled. */
  mcpTools?: ModuleMcpTool[]
}

export interface ModuleConfigState {
  id: string
  config: Record<string, unknown>
  secretsSet?: string[]
}

export interface ModuleSource {
  id: string
  name: string
  url: string
  hasToken: boolean
  builtin: boolean
  enabled: boolean
  insecureTls: boolean
  lastSyncAt: string | null
  lastError: string | null
  createdAt: string
}

export interface RegistryModuleVersion {
  version: string
  minBoardlabVersion?: string
  downloadUrl: string
  sha256?: string
  publishedAt?: string
}

export interface RegistryModuleEntry {
  id: string
  name: string
  category: string
  description?: string
  author?: string
  contracts: string[]
  versions: RegistryModuleVersion[]
}

export interface RegistryDocument {
  schemaVersion: number
  name?: string
  updatedAt?: string
  modules: RegistryModuleEntry[]
}

export interface MarketModuleSourceOffer {
  sourceId: string
  sourceName: string
  builtin: boolean
  latestVersion: string
  versions: RegistryModuleVersion[]
}

export interface MarketModule {
  id: string
  name: string
  category: string
  description?: string
  author?: string
  contracts: string[]
  latestVersion: string
  sources: MarketModuleSourceOffer[]
  installed: {
    version: string
    sourceId: string | null
    sourceName: string | null
    installKind: 'registry' | 'local-link' | 'local-copy' | 'legacy'
    enabled: boolean
  } | null
}

export interface LocalModulePreview {
  path: string
  manifest: ModuleManifest
  alreadyInstalled: boolean
}

/** A module asking a person a question through `module.request-answer@1`. */
export type ModuleRequestStatus = 'pending' | 'answered' | 'cancelled' | 'expired'
export interface ModuleRequest {
  id: string
  moduleId: string
  prompt: string
  choices: string[]
  status: ModuleRequestStatus
  answer: string | null
  createdAt: string
  expiresAt: string
  answeredBy: string | null
  cancelledBy: string | null
  updatedAt: string
  /** The holder whose call to the module asked; null when the module asked on its own. */
  requester: string | null
}

/** `gateToken` lets the holder send input through the console backend directly; boardd uses it for its own input. */
export interface LockResult { lease: Lease | null, token: string | null, gateToken: string | null, queued: { position: number } | null }
export interface SendResult { output: string, matched: boolean }

/** Events pushed on /api/events. Console bytes use /api/console. */
export type BoardEvent =
  | { type: 'changed', board: string | null }
  | { type: 'scan', scan: Scan }
  | { type: 'lease-stolen', board: string, from: string, by: string, reason: string }
  | { type: 'lease-granted', board: string, holder: string }
