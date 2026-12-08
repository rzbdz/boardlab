/** Wire protocol and types for out-of-process module communication. */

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
  /** UI schema declaration for settings / views */
  ui?: {
    title: string
    description?: string
    fields?: ModuleUiField[]
    actions?: ModuleUiAction[]
  }
}

export type ModuleFieldType = 'string' | 'password' | 'number' | 'boolean' | 'text'

export interface ModuleUiField {
  key: string
  label: string
  type: ModuleFieldType
  description?: string
  placeholder?: string
  required?: boolean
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
  error?: string | null
  sourceId?: string | null
  sourceName?: string | null
  installKind?: 'registry' | 'local-link' | 'local-copy' | 'legacy'
  installedVersion?: string | null
  sha256?: string | null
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
