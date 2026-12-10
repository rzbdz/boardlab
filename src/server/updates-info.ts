/**
 * Pure/local BoardLab build identity and update state reconciliation helpers (no network calls).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSemver } from '../shared/semver.ts'
import type { BoardlabUpdateInfo, BoardlabUpdateStatus, UpdateChannel, UpgradeResult } from '../shared/types.ts'

export const SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export interface CurrentBuildInfo {
  version: string
  commit: string | null
  shortCommit: string | null
  tag: string | null
  builtAt?: string | null
}

export interface SourceBuildInfo {
  commit: string | null
  shortCommit: string | null
  tag: string | null
}

export interface UpdateCheckResult {
  channel: UpdateChannel
  currentVersion: string
  currentCommit: string | null
  currentTag: string | null
  latestVersion: string | null
  latestCommit: string | null
  latestSummary: string | null
  behindCount: number | null
  status: BoardlabUpdateStatus
  updateAvailable: boolean
  error: string | null
}

export type ExecFn = (cmd: string, args: string[], cwd: string, timeoutMs?: number) => Promise<string>

export interface UpgradeOptions {
  /** Return a non-empty reason string to skip scheduling a restart right before restart. */
  canRestart?: () => string | null
}

export interface GitUpdateDriverOptions {
  scheduleRestart?: () => void
  exec?: ExecFn
  canRestart?: () => string | null
}

export interface UpdateDriver {
  current(): CurrentBuildInfo
  source?(): SourceBuildInfo
  check(channel: UpdateChannel): Promise<UpdateCheckResult>
  upgrade(channel: UpdateChannel, targetRef?: string | null, options?: UpgradeOptions): Promise<UpgradeResult>
}

function gitSync(args: string[], cwd: string): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null
  } catch {
    return null
  }
}

export function defaultRepoRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  for (const dir of [resolve(here, '..', '..'), resolve(here, '..'), process.cwd()]) {
    if (existsSync(join(dir, 'package.json'))) return dir
  }
  return process.cwd()
}

export function isSameCommit(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  return a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a))
}

export function isUndeployed(running: CurrentBuildInfo, source: SourceBuildInfo): boolean {
  return Boolean(running.commit && source.commit && !isSameCommit(running.commit, source.commit))
}

/** Read the local git checkout's current HEAD identity (cheap, no network). */
export function readSourceInfo(repoRoot: string): SourceBuildInfo {
  const commit = gitSync(['rev-parse', 'HEAD'], repoRoot)
  if (!commit) return { commit: null, shortCommit: null, tag: null }
  const shortCommit = gitSync(['rev-parse', '--short', 'HEAD'], repoRoot) ?? commit.slice(0, 7)
  const tag = gitSync(['describe', '--tags', '--exact-match', 'HEAD'], repoRoot)
  return { commit, shortCommit, tag }
}

/**
 * Read the built process identity from `dist/build-info.json` without overriding it with git HEAD.
 * Falls back to git HEAD only when `dist/build-info.json` is missing (dev runs from source).
 */
export function readBuildInfo(repoRoot: string): CurrentBuildInfo {
  let version = '0.0.0'
  const pkgPath = join(repoRoot, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
      if (typeof pkg.version === 'string' && pkg.version) version = pkg.version
    } catch {}
  }

  const buildInfoPath = join(repoRoot, 'dist', 'build-info.json')
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as Partial<CurrentBuildInfo>
      const commit = typeof info.commit === 'string' && info.commit ? info.commit : null
      const shortCommit = typeof info.shortCommit === 'string' && info.shortCommit
        ? info.shortCommit
        : (commit ? commit.slice(0, 7) : null)
      return {
        version: typeof info.version === 'string' && info.version ? info.version : version,
        commit,
        shortCommit,
        tag: typeof info.tag === 'string' && info.tag ? info.tag : null,
        builtAt: typeof info.builtAt === 'string' && info.builtAt ? info.builtAt : null,
      }
    } catch {}
  }

  const src = readSourceInfo(repoRoot)
  return { version, commit: src.commit, shortCommit: src.shortCommit, tag: src.tag, builtAt: null }
}

/** Parse `git ls-remote --tags origin` output into deduplicated SemVer tag entries sorted descending. */
export function parseRemoteSemverTags(stdout: string): Array<{ tag: string, commit: string }> {
  const byTag = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [sha, ref] = trimmed.split(/\s+/, 2)
    if (!sha || !ref || !ref.startsWith('refs/tags/')) continue
    const isPeeled = ref.endsWith('^{}')
    const tag = ref.slice('refs/tags/'.length).replace(/\^\{\}$/, '')
    if (!SEMVER_TAG_RE.test(tag)) continue
    if (isPeeled || !byTag.has(tag)) byTag.set(tag, sha)
  }
  return [...byTag.entries()]
    .map(([tag, commit]) => ({ tag, commit }))
    .sort((a, b) => compareSemver(b.tag, a.tag))
}

/**
 * Reconcile running build, local checkout HEAD, and any cached network check into a full
 * BoardlabUpdateInfo without performing any network operations.
 */
export function reconcileBoardlabUpdate(input: {
  channel: UpdateChannel
  running: CurrentBuildInfo
  source: SourceBuildInfo
  cached: { check: UpdateCheckResult, checkedAt: string } | null
  ignoredVersion: string | null
  upgrading: boolean
}): BoardlabUpdateInfo {
  const { channel, running, source, cached, ignoredVersion, upgrading } = input
  const undeployed = isUndeployed(running, source)
  const sourceRef = source.tag ?? source.shortCommit
  const base = {
    channel,
    currentVersion: running.version,
    currentCommit: running.shortCommit,
    currentTag: running.tag,
    runningVersion: running.version,
    runningCommit: running.shortCommit,
    runningTag: running.tag,
    builtAt: running.builtAt ?? null,
    sourceCommit: source.shortCommit,
    sourceTag: source.tag,
    ignoredVersion,
    upgrading,
  }

  let status: BoardlabUpdateStatus = 'unknown'
  let updateAvailable = false
  let latestVersion: string | null = null
  let latestCommit: string | null = null
  let latestSummary: string | null = null
  let behindCount: number | null = null
  let checkedAt: string | null = null
  let error: string | null = null

  if (cached && cached.check.channel === channel) {
    const c = cached.check
    status = c.status
    updateAvailable = c.updateAvailable
    latestVersion = c.latestVersion
    latestCommit = c.latestCommit
    latestSummary = c.latestSummary
    behindCount = c.behindCount
    checkedAt = cached.checkedAt
    error = c.error

    const sourceMatchesLatest = Boolean(
      isSameCommit(source.commit, c.latestCommit) || (source.tag && source.tag === c.latestVersion),
    )
    if (undeployed) {
      if (status !== 'update-available' || sourceMatchesLatest) {
        status = 'undeployed'
        updateAvailable = true
        latestVersion = sourceMatchesLatest && c.latestVersion ? c.latestVersion : sourceRef
        latestCommit = source.shortCommit
        if (sourceMatchesLatest) behindCount = 0
      }
    } else if (status === 'undeployed') {
      status = 'up-to-date'
      updateAvailable = false
    }
  } else if (undeployed) {
    status = 'undeployed'
    updateAvailable = true
    latestVersion = sourceRef
    latestCommit = source.shortCommit
  }

  const ignored = Boolean(updateAvailable && latestVersion && ignoredVersion === latestVersion)
  return {
    ...base,
    latestVersion,
    latestCommit,
    latestSummary,
    behindCount,
    status,
    updateAvailable,
    ignored,
    checkedAt,
    error,
  }
}
