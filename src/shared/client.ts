/** Typed boardd client over its Unix socket, shared by the CLI and the DSH plugin. */
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  BoardDetail, FastbootStatus, Lease, LocalModulePreview, LockResult, MarketModule, ModuleConfigState, ModuleInfo, ModuleRequest, ModuleSource, ModuleUiFileState, Scan, SendResult, Slot, State, TargetDetail, TargetSummary, UpdateChannel, UpdatesSummary, UpgradeResult,
} from './types.ts'
import type { LeaseClaims } from '../kernel/provider.ts'
import type { RunRecord } from '../kernel/runs.ts'

export const DEFAULT_PORT = 38127

export function defaultStateDir(): string {
  return process.env.BOARDS_STATE_DIR ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local/state'), 'troy-boards')
}

export const socketPathFor = (stateDir: string) => join(stateDir, 'boardd.sock')

export class BoardsApiError extends Error {
  constructor(readonly status: number, message: string, readonly code: string | null) { super(message) }
}

export class BoardsClient {
  constructor(readonly socketPath = socketPathFor(defaultStateDir()), readonly holder?: string) {}

  call<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    return new Promise((resolve, reject) => {
      const req = request({
        socketPath: this.socketPath, method, path, signal,
        headers: { ...(this.holder ? { 'x-boards-holder': this.holder } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if ((response.statusCode ?? 500) >= 400) {
            let parsed: { error?: string, code?: string } = {}
            try { parsed = JSON.parse(text) } catch {}
            return reject(new BoardsApiError(response.statusCode ?? 500, parsed.error ?? text, parsed.code ?? null))
          }
          resolve((response.headers['content-type'] ?? '').startsWith('application/json') ? JSON.parse(text) : text as T)
        })
      })
      req.on('error', error => reject((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ECONNREFUSED'
        ? new BoardsApiError(503, `boardd 没有运行（${this.socketPath}）`, 'unavailable') : error))
      if (payload) req.write(payload)
      req.end()
    })
  }

  state() { return this.call<State>('GET', '/api/state') }
  board(name: string) { return this.call<BoardDetail>('GET', `/api/board?name=${encodeURIComponent(name)}`) }
  lock(board: string, purpose: string, queue: 'none' | 'join' | 'wait' = 'none', signal?: AbortSignal) { return this.call<LockResult>('POST', '/api/lock', { board, purpose, queue }, signal) }
  unqueue(board: string) { return this.call<{ ok: true }>('POST', '/api/unqueue', { board }) }
  unlock(board: string, token?: string | null) { return this.call<{ ok: true }>('POST', '/api/unlock', { board, token }) }
  steal(board: string, reason: string) { return this.call<LockResult>('POST', '/api/steal', { board, reason }) }
  reset(board: string, token?: string | null) { return this.call<{ ok: true }>('POST', '/api/reset', { board, token }) }
  fastboot(board: string, token?: string | null) { return this.call<{ ok: true }>('POST', '/api/fastboot', { board, token }) }
  fastbootStatus(board: string, die?: string) { return this.call<FastbootStatus>('GET', `/api/fastboot/status?board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`) }
  fastbootCommand(board: string, action: 'erase' | 'reboot' | 'getvar', options: { die?: string, arg?: string, token?: string | null } = {}) {
    return this.call<{ output: string }>('POST', '/api/fastboot/command', { board, action, ...options })
  }
  flash(board: string, partition: string, file: string, options: { die?: string, reboot?: boolean, token?: string | null } = {}) {
    return this.call<{ output: string }>('POST', '/api/flash', { board, partition, file, ...options })
  }
  send(board: string, input: { die?: string, text: string, newline?: boolean, wait?: string, timeoutMs?: number, token?: string | null }) { return this.call<SendResult>('POST', '/api/send', { board, ...input }) }
  log(board: string, die?: string, lines = 200) { return this.call<{ lines: string[] }>('GET', `/api/log?board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}&lines=${lines}`) }
  stage(board: string, firmware: string, die?: string, token?: string | null) { return this.call<{ output: string }>('POST', '/api/stage', { board, firmware, die, token }) }
  boot(board: string, files: string[], die?: string, token?: string | null) { return this.call<{ output: string }>('POST', '/api/boot', { board, files, die, token }) }
  scan(input: { slots?: number[], boards?: string[], confirmed: boolean }) { return this.call<Scan>('POST', '/api/scan', input) }
  runs(limit = 100) { return this.call<{ runs: RunRecord[] }>('GET', `/api/runs?limit=${limit}`) }
  run(id: string) { return this.call<RunRecord>('GET', `/api/run?id=${encodeURIComponent(id)}`) }
  cancelRun(id: string) { return this.call<{ ok: true }>('POST', '/api/runs/cancel', { id }) }
  targets() { return this.call<{ targets: TargetSummary[] }>('GET', '/api/targets') }
  target(name: string) { return this.call<TargetDetail>('GET', `/api/target?name=${encodeURIComponent(name)}`) }
  lease(board: string) { return this.call<{ lease: LeaseClaims | null }>('GET', `/api/lease?board=${encodeURIComponent(board)}`) }
  scanStatus(id: string) { return this.call<Scan>('GET', `/api/scan?id=${encodeURIComponent(id)}`) }
  cancelScan(id: string) { return this.call<{ ok: true }>('POST', '/api/scan/cancel', { id }) }
  resolveProposals(ids: string[], decision: 'apply' | 'reject', names?: Record<string, string>) { return this.call<{ ok: true }>('POST', '/api/proposals', { ids, decision, names }) }
  saveSlot(input: { slot: number, module: string, label?: string | null, config: Record<string, string> }) { return this.call<Slot>('POST', '/api/slots', input) }
  removeSlot(slot: number) { return this.call<{ ok: true }>('POST', '/api/slots/remove', { slot }) }
  removeBoard(name: string) { return this.call<{ ok: true }>('POST', '/api/boards/remove', { name }) }
  exportToml() { return this.call<string>('GET', '/api/export.toml') }
  modules() { return this.call<{ modules: ModuleInfo[] }>('GET', '/api/modules') }
  moduleRequests() { return this.call<{ requests: ModuleRequest[] }>('GET', '/api/modules/requests') }
  answerModuleRequest(id: string, answer: string) { return this.call<ModuleRequest>('POST', '/api/modules/requests/answer', { id, answer }) }
  cancelModuleRequest(id: string) { return this.call<ModuleRequest>('POST', '/api/modules/requests/cancel', { id }) }
  module(id: string) { return this.call<ModuleInfo>('GET', `/api/module?id=${encodeURIComponent(id)}`) }
  toggleModule(id: string, enabled?: boolean) { return this.call<ModuleInfo>('POST', '/api/modules/toggle', { id, enabled }) }
  moduleConfig(id: string) { return this.call<ModuleConfigState>('GET', `/api/modules/config?id=${encodeURIComponent(id)}`) }
  saveModuleConfig(id: string, config: Record<string, unknown>) { return this.call<ModuleConfigState>('POST', '/api/modules/config', { id, config }) }
  runModuleAction(id: string, action: string, params?: Record<string, unknown>) { return this.call<unknown>('POST', '/api/modules/action', { id, action, params }) }
  moduleSources() { return this.call<{ sources: ModuleSource[] }>('GET', '/api/modules/sources') }
  saveModuleSource(input: { id?: string, name: string, url: string, token?: string | null, enabled?: boolean, insecureTls?: boolean }) { return this.call<ModuleSource>('POST', '/api/modules/sources', input) }
  removeModuleSource(id: string) { return this.call<{ ok: true }>('POST', '/api/modules/sources/remove', { id }) }
  syncModuleSources(id?: string) { return this.call<unknown>('POST', '/api/modules/sources/sync', id ? { id } : {}) }
  moduleMarket(refresh = false) { return this.call<{ modules: MarketModule[] }>('GET', `/api/modules/market${refresh ? '?refresh=1' : ''}`) }
  inspectLocalModule(path: string) { return this.call<LocalModulePreview>('POST', '/api/modules/local/inspect', { path }) }
  installModule(input: { id?: string, sourceId?: string, version?: string, localPath?: string, mode?: 'link' | 'copy' }) { return this.call<ModuleInfo>('POST', '/api/modules/install', input) }
  uninstallModule(id: string) { return this.call<{ ok: true }>('POST', '/api/modules/uninstall', { id }) }
  reloadModule(id: string) { return this.call<ModuleInfo>('POST', '/api/modules/reload', { id }) }
  uploadModuleFile(id: string, key: string, filename: string, contentBase64: string) { return this.call<ModuleUiFileState>('POST', '/api/modules/file/upload', { id, key, filename, contentBase64 }) }
  restoreModuleFile(id: string, key: string) { return this.call<ModuleUiFileState>('POST', '/api/modules/file/restore', { id, key }) }
  updates() { return this.call<UpdatesSummary>('GET', '/api/updates') }
  checkUpdates(syncSources = true) { return this.call<UpdatesSummary>('POST', '/api/updates/check', { syncSources }) }
  setUpdateChannel(channel: UpdateChannel) { return this.call<UpdatesSummary>('POST', '/api/updates/channel', { channel }) }
  ignoreUpdates(input: { scope: 'module' | 'all-modules' | 'boardlab' | 'clear', id?: string, version?: string }) { return this.call<UpdatesSummary>('POST', '/api/updates/ignore', input) }
  upgradeBoardlab(channel?: UpdateChannel) { return this.call<UpgradeResult>('POST', '/api/updates/upgrade', channel ? { channel } : {}) }
}
