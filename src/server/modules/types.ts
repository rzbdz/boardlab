/** Wire protocol and types for out-of-process module communication. */

export interface ModuleMcpTool {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  requiresLock?: boolean
}

export interface ModuleManifest {
  id: string
  name: string
  category: string
  version: string
  description?: string
  /** Executable entry point, e.g. "node dist/index.js" or "bin/runner" */
  entry: string
  /** Contracts provided by this module, e.g. ["lab.power@1"] */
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
  /** UI schema declaration for settings / views */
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
    fields?: ModuleUiField[]
    actions?: ModuleUiAction[]
  }
}

export interface ModuleUiNavTab {
  key: string
  label: string
  subtitle?: string
  icon?: string
  order?: number
  when?: 'hasSlots' | 'always'
  entry?: string
  layout?: 'default' | 'full'
}

export interface ModuleUiConsoleView {
  label?: string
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

export type ModuleFieldType = 'string' | 'password' | 'number' | 'boolean' | 'text'

export interface ModuleUiField {
  key: string
  label: string
  type: ModuleFieldType
  description?: string
  placeholder?: string
  required?: boolean
  optional?: boolean
  default?: unknown
}

export interface ModuleUiAction {
  id: string
  label: string
  description?: string
  danger?: boolean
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
  actions?: ModuleUiAction[]
  mcpTools?: ModuleMcpTool[]
}

/** JSON-RPC 2.0 message structures */
export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: string | number
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number
  result?: unknown
  error?: { code: number, message: string, data?: unknown }
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: Record<string, unknown>
}
