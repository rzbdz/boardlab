/**
 * BoardLab self-update driver: supports Stable (Git Tag `vX.Y.Z`) and Preview (`origin/main` commits) channels,
 * safe clean-tree validation, build execution, and graceful systemd restart.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSemver } from '../shared/semver.ts'
import type { BoardlabUpdateStatus, UpdateChannel, UpgradeResult } from '../shared/types.ts'

const SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export interface CurrentBuildInfo {
  version: string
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

export interface UpdateDriver {
  current(): CurrentBuildInfo
  check(channel: UpdateChannel): Promise<UpdateCheckResult>
  upgrade(channel: UpdateChannel, targetRef?: string | null): Promise<UpgradeResult>
}

function runExec(cmd: string, args: string[], cwd: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(cmd, args, {
      cwd,
      timeout: timeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (error, stdout, stderr) => {
      if (error) {
        const msg = `${stderr || stdout || error.message}`.trim()
        rejectPromise(new Error(msg || `${cmd} ${args.join(' ')} 失败`))
        return
      }
      resolvePromise(String(stdout ?? '').trim())
    })
  })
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
  const candidates = [
    resolve(here, '..', '..'),
    resolve(here, '..'),
    process.cwd(),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'package.json'))) return dir
  }
  return process.cwd()
}

export function readBuildInfo(repoRoot: string): CurrentBuildInfo {
  let version = '0.0.0'
  let commit: string | null = null
  let shortCommit: string | null = null
  let tag: string | null = null

  const buildInfoPath = join(repoRoot, 'dist', 'build-info.json')
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as Partial<CurrentBuildInfo>
      if (typeof info.version === 'string' && info.version) version = info.version
      if (typeof info.commit === 'string') commit = info.commit
      if (typeof info.shortCommit === 'string') shortCommit = info.shortCommit
      if (typeof info.tag === 'string') tag = info.tag
    } catch {}
  }

  const pkgPath = join(repoRoot, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
      if (typeof pkg.version === 'string' && pkg.version) version = pkg.version
    } catch {}
  }

  const liveCommit = gitSync(['rev-parse', 'HEAD'], repoRoot)
  if (liveCommit) {
    commit = liveCommit
    shortCommit = gitSync(['rev-parse', '--short', 'HEAD'], repoRoot) ?? liveCommit.slice(0, 7)
    tag = gitSync(['describe', '--tags', '--exact-match', 'HEAD'], repoRoot)
  }

  return { version, commit, shortCommit, tag }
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

export function createGitUpdateDriver(repoRoot = defaultRepoRoot(), options: { scheduleRestart?: () => void } = {}): UpdateDriver {
  const current = () => readBuildInfo(repoRoot)

  const check = async (channel: UpdateChannel): Promise<UpdateCheckResult> => {
    const info = current()
    const base = {
      channel,
      currentVersion: info.version,
      currentCommit: info.shortCommit,
      currentTag: info.tag,
    }

    if (!existsSync(join(repoRoot, '.git'))) {
      return {
        ...base,
        latestVersion: null,
        latestCommit: null,
        latestSummary: null,
        behindCount: null,
        status: 'error',
        updateAvailable: false,
        error: '当前运行目录不是 Git 仓库，无法检查远端更新',
      }
    }

    try {
      if (channel === 'stable') {
        const out = await runExec('git', ['ls-remote', '--tags', 'origin'], repoRoot, 15_000)
        const tags = parseRemoteSemverTags(out)
        if (!tags.length) {
          return {
            ...base,
            latestVersion: null,
            latestCommit: null,
            latestSummary: null,
            behindCount: null,
            status: 'no-tags',
            updateAvailable: false,
            error: null,
          }
        }
        const top = tags[0]!
        let status: BoardlabUpdateStatus = 'up-to-date'
        let updateAvailable = false

        if (info.tag) {
          const cmp = compareSemver(top.tag, info.tag)
          if (cmp > 0) { status = 'update-available'; updateAvailable = true }
          else if (cmp < 0) status = 'ahead'
        } else if (info.commit && top.commit === info.commit) {
          status = 'up-to-date'
        } else {
          const cmp = compareSemver(top.tag, info.version)
          if (cmp > 0) {
            status = 'update-available'
            updateAvailable = true
          } else {
            const isAncestor = await runExec('git', ['merge-base', '--is-ancestor', top.commit, 'HEAD'], repoRoot, 5_000)
              .then(() => true)
              .catch(() => false)
            if (isAncestor) status = 'ahead'
            else { status = 'update-available'; updateAvailable = true }
          }
        }

        return {
          ...base,
          latestVersion: top.tag,
          latestCommit: top.commit.slice(0, 7),
          latestSummary: null,
          behindCount: null,
          status,
          updateAvailable,
          error: null,
        }
      }

      // Preview channel: track origin/main commits
      await runExec('git', ['fetch', '--no-tags', 'origin', 'main'], repoRoot, 20_000)
      const latestFull = await runExec('git', ['rev-parse', 'origin/main'], repoRoot, 5_000)
      const latestShort = await runExec('git', ['rev-parse', '--short', 'origin/main'], repoRoot, 5_000)
      const latestSummary = await runExec('git', ['log', '-1', '--format=%s', 'origin/main'], repoRoot, 5_000).catch(() => null)
      const behindRaw = await runExec('git', ['rev-list', '--count', 'HEAD..origin/main'], repoRoot, 5_000)
      const behindCount = Number.parseInt(behindRaw, 10) || 0

      if (behindCount > 0) {
        return {
          ...base,
          latestVersion: latestShort,
          latestCommit: latestFull.slice(0, 7),
          latestSummary,
          behindCount,
          status: 'update-available',
          updateAvailable: true,
          error: null,
        }
      }

      const aheadRaw = await runExec('git', ['rev-list', '--count', 'origin/main..HEAD'], repoRoot, 5_000).catch(() => '0')
      const aheadCount = Number.parseInt(aheadRaw, 10) || 0
      return {
        ...base,
        latestVersion: latestShort,
        latestCommit: latestFull.slice(0, 7),
        latestSummary,
        behindCount: 0,
        status: aheadCount > 0 ? 'ahead' : 'up-to-date',
        updateAvailable: false,
        error: null,
      }
    } catch (error) {
      return {
        ...base,
        latestVersion: null,
        latestCommit: null,
        latestSummary: null,
        behindCount: null,
        status: 'error',
        updateAvailable: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const upgrade = async (channel: UpdateChannel, targetRef?: string | null): Promise<UpgradeResult> => {
    const before = current()
    const fromVersion = before.tag ?? `${before.version}${before.shortCommit ? ` (${before.shortCommit})` : ''}`

    if (!existsSync(join(repoRoot, '.git'))) {
      throw new Error('当前运行目录不是 Git 仓库，无法自动升级')
    }
    const dirty = await runExec('git', ['status', '--porcelain'], repoRoot, 5_000)
    if (dirty) {
      throw new Error('仓库存在未提交改动，请先清理或暂存后再升级')
    }

    let toVersion: string
    if (channel === 'stable') {
      await runExec('git', ['fetch', '--tags', 'origin'], repoRoot, 30_000)
      const out = await runExec('git', ['ls-remote', '--tags', 'origin'], repoRoot, 15_000)
      const tags = parseRemoteSemverTags(out)
      const targetTag = targetRef && SEMVER_TAG_RE.test(targetRef) ? targetRef : tags[0]?.tag
      if (!targetTag) {
        throw new Error('远端尚无正式发布 Tag，无法在稳定版通道升级；可切换到「预览版 (main)」通道')
      }
      await runExec('git', ['checkout', '--detach', targetTag], repoRoot, 15_000)
      toVersion = targetTag
    } else {
      await runExec('git', ['fetch', 'origin', 'main'], repoRoot, 30_000)
      await runExec('git', ['checkout', 'main'], repoRoot, 15_000)
      await runExec('git', ['pull', '--ff-only', 'origin', 'main'], repoRoot, 30_000)
      const afterShort = await runExec('git', ['rev-parse', '--short', 'HEAD'], repoRoot, 5_000)
      toVersion = `main (${afterShort})`
    }

    try {
      await runExec('pnpm', ['install', '--frozen-lockfile'], repoRoot, 180_000)
    } catch {
      await runExec('pnpm', ['install'], repoRoot, 180_000)
    }
    await runExec('pnpm', ['run', 'build'], repoRoot, 120_000)

    const managedBySystemd = Boolean(process.env.INVOCATION_ID)
    if (managedBySystemd || options.scheduleRestart) {
      const restartFn = options.scheduleRestart ?? (() => {
        setTimeout(() => process.kill(process.pid, 'SIGTERM'), 400)
      })
      restartFn()
      return {
        ok: true,
        channel,
        fromVersion,
        toVersion,
        restartScheduled: true,
        message: `已升级到 ${toVersion}，服务即将自动重启。`,
      }
    }

    return {
      ok: true,
      channel,
      fromVersion,
      toVersion,
      restartScheduled: false,
      message: `已构建新版 ${toVersion}，请重启 boardd 进程以生效。`,
    }
  }

  return { current, check, upgrade }
}
