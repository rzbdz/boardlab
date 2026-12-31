/**
 * Module Marketplace: manages official & custom registry sources, caches registry indexes,
 * aggregates multi-source packages by module ID, and handles archive/local verification.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { basename, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import type {
  LocalModulePreview,
  MarketModule,
  MarketModuleSourceOffer,
  ModuleInfo,
  ModuleManifest,
  ModuleSource,
  RegistryDocument,
  RegistryModuleEntry,
  RegistryModuleVersion,
} from '../../shared/types.ts'

export const OFFICIAL_SOURCE_ID = 'official'
export const OFFICIAL_SOURCE_NAME = 'BoardLab 官方源 (boardlab-hub)'
export const OFFICIAL_SOURCE_URL = process.env.BOARDS_OFFICIAL_REGISTRY_URL
  || 'https://raw.githubusercontent.com/troy-mitchell/boardlab-hub/main/dist/registry.json'

/** Earlier default addresses of the official source, all on an internal GitLab with a private certificate. */
const PREVIOUS_OFFICIAL_SOURCE_URLS: readonly string[] = [
  'https://gitlab.dc.com/troy/boardlab-hub/-/raw/main/dist/registry.json',
  'https://gitlab.dc.com:8443/ai-tools/boardlab-hub/-/raw/main/dist/registry.json',
  'https://gitlab.dc.com:8443/troy/boardlab-hub/-/raw/main/dist/registry.json',
]

const FETCH_TIMEOUT_MS = 12_000
const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,48}$/

export interface SourceRow {
  id: string
  name: string
  url: string
  auth_token: string | null
  builtin: number
  enabled: number
  insecure_tls: number
  last_sync_at: string | null
  last_error: string | null
  created_at: string
}

export const MAX_FRONTEND_STYLES = 8

/** A relative path inside the module's ui directory with one of `extensions`: plain names, no dot segments. */
function relativeUiPath(value: unknown, extensions: string): boolean {
  return typeof value === 'string' && new RegExp(`^(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*\\.(?:${extensions})$`).test(value)
}

function validFrontend(frontend: { version?: unknown, entry?: unknown, styles?: unknown } | null): boolean {
  if (frontend?.version === 1) return relativeUiPath(frontend.entry, 'html')
  if (frontend?.version !== 2 || !relativeUiPath(frontend.entry, 'js|mjs')) return false
  const styles = frontend.styles
  return styles === undefined
    || (Array.isArray(styles) && styles.length <= MAX_FRONTEND_STYLES && styles.every(style => relativeUiPath(style, 'css')))
}

export function validateManifest(manifest: unknown, where: string): ModuleManifest {
  if (!manifest || typeof manifest !== 'object') throw new Error(`${where}: manifest.json 格式无效`)
  const m = manifest as Record<string, unknown>
  for (const key of ['id', 'name', 'category', 'version', 'entry'] as const) {
    if (typeof m[key] !== 'string' || !m[key].trim()) {
      throw new Error(`${where}: manifest.json 缺少合法字段 ${key}`)
    }
  }
  if (!Array.isArray(m.contracts) || !m.contracts.every(c => typeof c === 'string')) {
    throw new Error(`${where}: manifest.json 的 contracts 必须是字符串数组`)
  }
  const frontend = (m.ui as { frontend?: { version?: unknown, entry?: unknown, styles?: unknown } } | null | undefined)?.frontend
  if (frontend !== undefined && !validFrontend(frontend)) {
    throw new Error(`${where}: manifest.json 的 ui.frontend 需要版本 1 和相对 HTML 路径，或版本 2、相对 .js 或 .mjs 入口和至多 ${MAX_FRONTEND_STYLES} 个相对 .css 样式表`)
  }
  if (m.exclusiveGroup !== undefined) {
    if (typeof m.exclusiveGroup !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(m.exclusiveGroup.trim())) {
      throw new Error(`${where}: manifest.json 的 exclusiveGroup 格式不合法`)
    }
  }
  if (m.mcp !== undefined) {
    if (!m.mcp || typeof m.mcp !== 'object') throw new Error(`${where}: manifest.json 的 mcp 必须是对象`)
    const tools = (m.mcp as { tools?: unknown }).tools
    if (tools !== undefined) {
      if (!Array.isArray(tools)) throw new Error(`${where}: manifest.json 的 mcp.tools 必须是数组`)
      for (const tool of tools) {
        if (!tool || typeof tool !== 'object') throw new Error(`${where}: manifest.json 的 mcp.tools 条目无效`)
        const t = tool as Record<string, unknown>
        if (typeof t.name !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(t.name)) {
          throw new Error(`${where}: manifest.json 的 mcp tool 名称不合法`)
        }
        if (typeof t.description !== 'string' || !t.description.trim()) {
          throw new Error(`${where}: manifest.json 的 mcp tool ${t.name} 缺少 description`)
        }
      }
    }
  }
  return manifest as ModuleManifest
}

import { compareSemver } from '../../shared/semver.ts'
export { compareSemver }

function sortVersionsDesc(versions: RegistryModuleVersion[]): RegistryModuleVersion[] {
  return [...versions].sort((a, b) => compareSemver(b.version, a.version))
}

function isArchivePath(p: string): boolean {
  return /\.(tgz|tar\.gz)$/i.test(p)
}

export function extractArchive(archivePath: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true })
  execFileSync('tar', ['-xzf', archivePath, '-C', targetDir])
}

/** Locate the directory containing manifest.json inside an extracted archive (root or single top-level dir). */
export function findExtractedModuleRoot(extractedDir: string): string {
  if (existsSync(join(extractedDir, 'manifest.json'))) return extractedDir
  const entries = (existsSync(extractedDir) && statSync(extractedDir).isDirectory() ? readdirSync(extractedDir) : [])
    .filter(name => !name.startsWith('.'))
  if (entries.length === 1) {
    const candidate = join(extractedDir, entries[0]!)
    if (statSync(candidate).isDirectory() && existsSync(join(candidate, 'manifest.json'))) {
      return candidate
    }
  }
  throw new Error('模块压缩包中未找到 manifest.json')
}

export class ModuleMarketplace {
  readonly cacheDir: string
  readonly stagingDir: string

  constructor(
    private readonly db: DatabaseSync,
    private readonly managedRoot: string,
    private readonly localHubDir: string | null = null,
  ) {
    this.cacheDir = join(managedRoot, 'cache', 'sources')
    this.stagingDir = join(managedRoot, 'staging')
    mkdirSync(this.cacheDir, { recursive: true })
    mkdirSync(this.stagingDir, { recursive: true })
    this.ensureSchemaAndBuiltin()
  }

  private ensureSchemaAndBuiltin(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS module_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        auth_token TEXT,
        builtin INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        insecure_tls INTEGER NOT NULL DEFAULT 0,
        last_sync_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL
      );
    `)
    const cols = this.db.prepare('PRAGMA table_info(module_sources)').all().map(r => String(r.name))
    if (!cols.includes('insecure_tls')) {
      this.db.exec('ALTER TABLE module_sources ADD COLUMN insecure_tls INTEGER NOT NULL DEFAULT 0')
      this.db.exec("UPDATE module_sources SET insecure_tls=1 WHERE id='official'")
    }
    const existing = this.db.prepare('SELECT id, url FROM module_sources WHERE id=?').get(OFFICIAL_SOURCE_ID) as { id: string, url: string } | undefined
    if (!existing) {
      this.db.prepare(`
        INSERT INTO module_sources(id, name, url, auth_token, builtin, enabled, insecure_tls, created_at)
        VALUES(?, ?, ?, NULL, 1, 1, 0, ?)
      `).run(OFFICIAL_SOURCE_ID, OFFICIAL_SOURCE_NAME, OFFICIAL_SOURCE_URL, new Date().toISOString())
    } else {
      this.db.prepare('UPDATE module_sources SET builtin=1 WHERE id=?').run(OFFICIAL_SOURCE_ID)
      if (existing.url !== OFFICIAL_SOURCE_URL && PREVIOUS_OFFICIAL_SOURCE_URLS.includes(existing.url)) {
        // The cached index names packages on the old host; drop it so the next listing or install fetches the new one.
        this.db.prepare('UPDATE module_sources SET url=?, insecure_tls=0, last_sync_at=NULL, last_error=NULL WHERE id=?').run(OFFICIAL_SOURCE_URL, OFFICIAL_SOURCE_ID)
        rmSync(this.cachePath(OFFICIAL_SOURCE_ID), { force: true })
      }
    }
  }

  private toSource(row: SourceRow): ModuleSource {
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      hasToken: Boolean(row.auth_token),
      builtin: row.builtin === 1,
      enabled: row.enabled === 1,
      insecureTls: row.insecure_tls === 1,
      lastSyncAt: row.last_sync_at,
      lastError: row.last_error,
      createdAt: row.created_at,
    }
  }

  private getSourceRow(id: string): SourceRow | null {
    return (this.db.prepare('SELECT * FROM module_sources WHERE id=?').get(id) as SourceRow | undefined) ?? null
  }

  listSources(): ModuleSource[] {
    const rows = this.db.prepare('SELECT * FROM module_sources ORDER BY builtin DESC, created_at ASC, id ASC').all() as unknown as SourceRow[]
    return rows.map(r => this.toSource(r))
  }

  sourceName(id: string | null | undefined): string | null {
    if (!id) return null
    const row = this.getSourceRow(id)
    return row ? row.name : id
  }

  saveSource(input: { id?: string, name: string, url: string, token?: string | null, enabled?: boolean, insecureTls?: boolean }): ModuleSource {
    const name = input.name?.trim()
    let urlRaw = input.url?.trim()
    if (!name) throw new Error('源名称不能为空')
    if (!urlRaw) throw new Error('源地址不能为空')
    if (/^https?:\/\//i.test(urlRaw) && urlRaw.endsWith('.git')) {
      urlRaw = `${urlRaw.slice(0, -4)}/-/raw/main/dist/registry.json`
    }
    let parsed: URL
    try { parsed = new URL(urlRaw) } catch { throw new Error('源地址不是合法 URL') }
    if (!/^https?:$|^file:$/.test(parsed.protocol)) {
      throw new Error('源地址仅支持 http://、https:// 或 file://')
    }

    const id = (input.id?.trim() || this.slugify(name)).toLowerCase()
    if (!SOURCE_ID_PATTERN.test(id)) {
      throw new Error('源 ID 仅允许小写字母、数字、短横线与下划线')
    }

    const existing = this.getSourceRow(id)
    if (existing?.builtin === 1) throw new Error('内置官方源不可编辑')
    const enabled = input.enabled === undefined ? (existing ? existing.enabled : 1) : (input.enabled ? 1 : 0)
    const insecureTls = input.insecureTls === undefined ? (existing ? existing.insecure_tls : 0) : (input.insecureTls ? 1 : 0)
    const token = input.token === undefined
      ? (existing?.auth_token ?? null)
      : (input.token && input.token.trim() ? input.token.trim() : null)

    if (existing) {
      this.db.prepare(`
        UPDATE module_sources SET name=?, url=?, auth_token=?, enabled=?, insecure_tls=? WHERE id=?
      `).run(name, urlRaw, token, enabled, insecureTls, id)
    } else {
      this.db.prepare(`
        INSERT INTO module_sources(id, name, url, auth_token, builtin, enabled, insecure_tls, created_at)
        VALUES(?, ?, ?, ?, 0, ?, ?, ?)
      `).run(id, name, urlRaw, token, enabled, insecureTls, new Date().toISOString())
    }
    return this.toSource(this.getSourceRow(id)!)
  }

  removeSource(id: string): void {
    const existing = this.getSourceRow(id)
    if (!existing) throw new Error(`没有找到模块源：${id}`)
    if (existing.builtin === 1) throw new Error('内置官方源不可删除')
    this.db.prepare('DELETE FROM module_sources WHERE id=?').run(id)
    const cacheFile = this.cachePath(id)
    if (existsSync(cacheFile)) rmSync(cacheFile, { force: true })
  }

  private slugify(name: string): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
    const candidate = base || `source-${randomUUID().slice(0, 6)}`
    if (!this.getSourceRow(candidate)) return candidate
    return `${candidate}-${randomUUID().slice(0, 4)}`
  }

  private cachePath(sourceId: string): string {
    return join(this.cacheDir, `${sourceId}.json`)
  }

  private readCache(sourceId: string): RegistryDocument | null {
    const file = this.cachePath(sourceId)
    if (!existsSync(file)) return null
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as RegistryDocument
    } catch {
      return null
    }
  }

  private writeCache(sourceId: string, doc: RegistryDocument): void {
    writeFileSync(this.cachePath(sourceId), JSON.stringify(doc, null, 2))
  }

  private localHubRegistryPath(): string | null {
    if (!this.localHubDir) return null
    const candidate = join(this.localHubDir, 'dist', 'registry.json')
    return existsSync(candidate) ? candidate : null
  }

  private httpGetBytes(urlStr: string, headers: Record<string, string>, insecureTls: boolean, redirectsLeft = 5): Promise<Buffer> {
    return new Promise((resolveBuf, reject) => {
      const parsed = new URL(urlStr)
      const isHttps = parsed.protocol === 'https:'
      const req = (isHttps ? httpsRequest : httpRequest)(parsed, {
        method: 'GET',
        headers,
        ...(isHttps ? { rejectUnauthorized: !insecureTls } : {}),
      }, res => {
        const status = res.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
          res.resume()
          const nextUrl = new URL(res.headers.location, parsed)
          const nextHeaders = nextUrl.origin === parsed.origin
            ? headers
            : Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'private-token'))
          this.httpGetBytes(nextUrl.toString(), nextHeaders, insecureTls, redirectsLeft - 1).then(resolveBuf, reject)
          return
        }
        if (status < 200 || status >= 300) {
          res.resume()
          reject(new Error(`HTTP ${status} ${res.statusMessage ?? ''}`.trim()))
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
        res.on('end', () => resolveBuf(Buffer.concat(chunks)))
        res.on('error', reject)
      })
      req.setTimeout(FETCH_TIMEOUT_MS, () => {
        req.destroy(new Error(`请求超时（>${FETCH_TIMEOUT_MS / 1000}s）`))
      })
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || err.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || err.code === 'SELF_SIGNED_CERT_IN_CHAIN' || err.code === 'CERT_HAS_EXPIRED' || err.code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
          reject(new Error(`TLS 证书校验失败（${err.code}），可在编辑源时开启「跳过 TLS 证书校验」`))
          return
        }
        if (err.code) {
          reject(new Error(`网络请求失败（${err.code}${err.message ? `: ${err.message}` : ''}）`))
          return
        }
        reject(err)
      })
      req.end()
    })
  }

  private async fetchBytes(urlStr: string, authToken: string | null, insecureTls = false): Promise<Buffer> {
    const parsed = new URL(urlStr)
    if (parsed.protocol === 'file:') {
      const filePath = fileURLToPath(parsed)
      if (!existsSync(filePath)) throw new Error(`本地文件不存在：${filePath}`)
      return readFileSync(filePath)
    }
    const headers: Record<string, string> = { Accept: 'application/json, application/octet-stream, */*' }
    if (authToken) headers['PRIVATE-TOKEN'] = authToken
    return this.httpGetBytes(urlStr, headers, insecureTls)
  }

  private parseRegistryDoc(raw: string): RegistryDocument {
    const doc = JSON.parse(raw) as RegistryDocument
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.modules)) {
      throw new Error('registry.json 格式不正确：缺少 modules 数组')
    }
    for (const mod of doc.modules) {
      if (!mod.id || !mod.name || !mod.category || !Array.isArray(mod.versions) || !mod.versions.length) {
        throw new Error(`registry.json 中存在不完整的模块条目：${mod?.id ?? 'unknown'}`)
      }
    }
    return doc
  }

  async syncSource(id: string): Promise<{ source: ModuleSource, moduleCount: number, fallbackUsed?: boolean }> {
    const row = this.getSourceRow(id)
    if (!row) throw new Error(`没有找到模块源：${id}`)
    const now = new Date().toISOString()
    try {
      const buf = await this.fetchBytes(row.url, row.auth_token, row.insecure_tls === 1)
      const doc = this.parseRegistryDoc(buf.toString('utf8'))
      this.writeCache(id, doc)
      this.db.prepare('UPDATE module_sources SET last_sync_at=?, last_error=NULL WHERE id=?').run(now, id)
      return { source: this.toSource(this.getSourceRow(id)!), moduleCount: doc.modules.length }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // For the built-in official source, fall back to the local hub build when the remote registry is unreachable.
      if (row.builtin === 1) {
        const localReg = this.localHubRegistryPath()
        if (localReg) {
          try {
            const doc = this.parseRegistryDoc(readFileSync(localReg, 'utf8'))
            this.writeCache(id, doc)
            this.db.prepare('UPDATE module_sources SET last_sync_at=?, last_error=? WHERE id=?')
              .run(now, `远端暂不可达（${msg}），已使用本地 hub 索引`, id)
            return { source: this.toSource(this.getSourceRow(id)!), moduleCount: doc.modules.length, fallbackUsed: true }
          } catch {
            // fall through to error recording
          }
        }
      }
      this.db.prepare('UPDATE module_sources SET last_sync_at=?, last_error=? WHERE id=?').run(now, msg, id)
      throw new Error(`同步源「${row.name}」失败：${msg}`)
    }
  }

  async syncAllSources(): Promise<Array<{ id: string, ok: boolean, moduleCount?: number, error?: string }>> {
    const sources = this.listSources().filter(s => s.enabled)
    const results: Array<{ id: string, ok: boolean, moduleCount?: number, error?: string }> = []
    for (const s of sources) {
      try {
        const res = await this.syncSource(s.id)
        results.push({ id: s.id, ok: true, moduleCount: res.moduleCount })
      } catch (err) {
        results.push({ id: s.id, ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return results
  }

  async listMarket(installed: ModuleInfo[], options: { refresh?: boolean } = {}): Promise<MarketModule[]> {
    const sources = this.listSources().filter(s => s.enabled)
    for (const s of sources) {
      if (options.refresh || !this.readCache(s.id)) {
        try { await this.syncSource(s.id) } catch { /* keep stale cache if any */ }
      }
    }
    return this.listCachedMarket(installed)
  }

  /** Synchronously aggregate cached registry indexes without performing any network calls. */
  listCachedMarket(installed: ModuleInfo[]): MarketModule[] {
    const sources = this.listSources().filter(s => s.enabled)
    const installedById = new Map(installed.map(m => [m.manifest.id, m]))
    const aggregated = new Map<string, {
      entry: RegistryModuleEntry
      offers: MarketModuleSourceOffer[]
    }>()

    for (const s of sources) {
      const doc = this.readCache(s.id)
      if (!doc) continue
      for (const entry of doc.modules) {
        const sorted = sortVersionsDesc(entry.versions)
        if (!sorted.length) continue
        const offer: MarketModuleSourceOffer = {
          sourceId: s.id,
          sourceName: s.name,
          builtin: s.builtin,
          latestVersion: sorted[0]!.version,
          versions: sorted,
        }
        const existing = aggregated.get(entry.id)
        if (!existing) {
          aggregated.set(entry.id, { entry, offers: [offer] })
        } else {
          existing.offers.push(offer)
          // Prefer builtin source metadata if available
          if (s.builtin) existing.entry = entry
        }
      }
    }

    const list: MarketModule[] = []
    for (const { entry, offers } of aggregated.values()) {
      offers.sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.sourceName.localeCompare(b.sourceName))
      const latestVersion = offers.reduce((best, o) => compareSemver(o.latestVersion, best) > 0 ? o.latestVersion : best, offers[0]!.latestVersion)
      const inst = installedById.get(entry.id)
      list.push({
        id: entry.id,
        name: entry.name,
        category: entry.category,
        description: entry.description,
        author: entry.author,
        contracts: entry.contracts,
        latestVersion,
        sources: offers,
        installed: inst ? {
          version: inst.installedVersion ?? inst.manifest.version,
          sourceId: inst.sourceId ?? null,
          sourceName: inst.sourceName ?? this.sourceName(inst.sourceId),
          installKind: inst.installKind ?? 'legacy',
          enabled: inst.enabled,
        } : null,
      })
    }

    return list.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
  }

  /** Download, verify sha256, and extract a package from a specific source into a staging directory. */
  async stageFromSource(moduleId: string, sourceId: string, version?: string): Promise<{
    extractedRoot: string
    stageDir: string
    manifest: ModuleManifest
    version: string
    sha256: string
    source: ModuleSource
  }> {
    const row = this.getSourceRow(sourceId)
    if (!row) throw new Error(`没有找到模块源：${sourceId}`)
    if (row.enabled !== 1) throw new Error(`模块源「${row.name}」已禁用`)

    let doc = this.readCache(sourceId)
    if (!doc) {
      await this.syncSource(sourceId)
      doc = this.readCache(sourceId)
    }
    if (!doc) throw new Error(`模块源「${row.name}」暂无可用索引，请先同步`)

    const entry = doc.modules.find(m => m.id === moduleId)
    if (!entry) throw new Error(`源「${row.name}」中未找到模块 ${moduleId}`)

    const sorted = sortVersionsDesc(entry.versions)
    const targetVer = version ? sorted.find(v => v.version === version) : sorted[0]
    if (!targetVer) throw new Error(`源「${row.name}」中没有 ${moduleId}@${version}`)

    let archiveBuf: Buffer
    try {
      archiveBuf = await this.fetchBytes(targetVer.downloadUrl, row.auth_token, row.insecure_tls === 1)
    } catch (err) {
      // Fallback to local hub packages dir for builtin official source when the remote package is unreachable
      if (row.builtin === 1 && this.localHubDir) {
        const filename = basename(new URL(targetVer.downloadUrl).pathname)
        const localPkg = join(this.localHubDir, 'dist', 'packages', filename)
        if (existsSync(localPkg)) {
          archiveBuf = readFileSync(localPkg)
        } else {
          throw new Error(`下载模块包失败：${err instanceof Error ? err.message : String(err)}`)
        }
      } else {
        throw new Error(`下载模块包失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const actualSha = createHash('sha256').update(archiveBuf).digest('hex')
    if (targetVer.sha256 && targetVer.sha256.toLowerCase() !== actualSha.toLowerCase()) {
      throw new Error(`模块包 SHA-256 校验失败（期望 ${targetVer.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`)
    }

    const stageDir = join(this.stagingDir, `${moduleId}-${randomUUID().slice(0, 8)}`)
    const archiveFile = join(stageDir, 'package.tgz')
    const extractDir = join(stageDir, 'extracted')
    mkdirSync(stageDir, { recursive: true })
    try {
      writeFileSync(archiveFile, archiveBuf)
      extractArchive(archiveFile, extractDir)
      const extractedRoot = findExtractedModuleRoot(extractDir)
      const manifest = validateManifest(JSON.parse(readFileSync(join(extractedRoot, 'manifest.json'), 'utf8')), `${moduleId}@${targetVer.version}`)
      if (manifest.id !== moduleId) {
        throw new Error(`包内 manifest.id（${manifest.id}）与目标模块（${moduleId}）不一致`)
      }
      return {
        extractedRoot,
        stageDir,
        manifest,
        version: targetVer.version,
        sha256: actualSha,
        source: this.toSource(row),
      }
    } catch (err) {
      rmSync(stageDir, { recursive: true, force: true })
      throw err
    }
  }

  /** Inspect a local directory or .tgz archive and preview its manifest.json. */
  inspectLocal(localPath: string, installedIds: Set<string>): LocalModulePreview {
    const absPath = resolve(localPath.trim())
    if (!existsSync(absPath)) throw new Error(`路径不存在：${absPath}`)
    const st = statSync(absPath)
    if (st.isDirectory()) {
      const manifestFile = join(absPath, 'manifest.json')
      if (!existsSync(manifestFile)) throw new Error(`目录中未找到 manifest.json：${absPath}`)
      const manifest = validateManifest(JSON.parse(readFileSync(manifestFile, 'utf8')), absPath)
      return { path: absPath, manifest, alreadyInstalled: installedIds.has(manifest.id) }
    }
    if (st.isFile() && isArchivePath(absPath)) {
      const stageDir = join(this.stagingDir, `inspect-${randomUUID().slice(0, 8)}`)
      try {
        extractArchive(absPath, stageDir)
        const root = findExtractedModuleRoot(stageDir)
        const manifest = validateManifest(JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')), absPath)
        return { path: absPath, manifest, alreadyInstalled: installedIds.has(manifest.id) }
      } finally {
        rmSync(stageDir, { recursive: true, force: true })
      }
    }
    throw new Error('仅支持模块目录或 .tgz / .tar.gz 压缩包')
  }

  /** Stage a local directory or .tgz archive for copy installation. */
  stageFromLocal(localPath: string): {
    extractedRoot: string
    stageDir: string
    manifest: ModuleManifest
    sha256: string | null
  } {
    const absPath = resolve(localPath.trim())
    if (!existsSync(absPath)) throw new Error(`路径不存在：${absPath}`)
    const st = statSync(absPath)
    const stageDir = join(this.stagingDir, `local-${randomUUID().slice(0, 8)}`)
    const extractDir = join(stageDir, 'extracted')
    mkdirSync(extractDir, { recursive: true })
    try {
      let sha256: string | null = null
      if (st.isDirectory()) {
        cpSync(absPath, extractDir, { recursive: true, filter: src => !src.endsWith('/.git') && !src.endsWith('/node_modules') })
      } else if (st.isFile() && isArchivePath(absPath)) {
        const copyPath = join(stageDir, 'local.tgz')
        copyFileSync(absPath, copyPath)
        sha256 = createHash('sha256').update(readFileSync(copyPath)).digest('hex')
        extractArchive(copyPath, extractDir)
      } else {
        throw new Error('仅支持模块目录或 .tgz / .tar.gz 压缩包')
      }
      const extractedRoot = findExtractedModuleRoot(extractDir)
      const manifest = validateManifest(JSON.parse(readFileSync(join(extractedRoot, 'manifest.json'), 'utf8')), absPath)
      return { extractedRoot, stageDir, manifest, sha256 }
    } catch (err) {
      rmSync(stageDir, { recursive: true, force: true })
      throw err
    }
  }
}
