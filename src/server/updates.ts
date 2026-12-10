/**
 * BoardLab self-update driver: tracks running build vs local checkout HEAD vs remote channel
 * (Stable SemVer tags / Preview `origin/main`), handles deploy-only and full upgrades safely.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { compareSemver } from '../shared/semver.ts'
import type { UpdateChannel, UpgradeResult } from '../shared/types.ts'
import {
  SEMVER_TAG_RE,
  defaultRepoRoot,
  isSameCommit,
  isUndeployed,
  parseRemoteSemverTags,
  readBuildInfo,
  readSourceInfo,
  type CurrentBuildInfo,
  type GitUpdateDriverOptions,
  type SourceBuildInfo,
  type UpdateCheckResult,
  type UpdateDriver,
  type UpgradeOptions,
} from './updates-info.ts'

export {
  defaultRepoRoot,
  isSameCommit,
  isUndeployed,
  parseRemoteSemverTags,
  readBuildInfo,
  readSourceInfo,
  reconcileBoardlabUpdate,
  type CurrentBuildInfo,
  type ExecFn,
  type GitUpdateDriverOptions,
  type SourceBuildInfo,
  type UpdateCheckResult,
  type UpdateDriver,
  type UpgradeOptions,
} from './updates-info.ts'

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

export function createGitUpdateDriver(repoRoot = defaultRepoRoot(), options: GitUpdateDriverOptions = {}): UpdateDriver {
  const exec = options.exec ?? runExec
  const runningSnapshot = readBuildInfo(repoRoot)

  const current = (): CurrentBuildInfo => ({ ...runningSnapshot })
  const source = (): SourceBuildInfo => readSourceInfo(repoRoot)

  const check = async (channel: UpdateChannel): Promise<UpdateCheckResult> => {
    const running = current()
    const src = source()
    const undeployed = isUndeployed(running, src)
    const sourceRef = src.tag ?? src.shortCommit
    const base = {
      channel,
      currentVersion: running.version,
      currentCommit: running.shortCommit,
      currentTag: running.tag,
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
        const out = await exec('git', ['ls-remote', '--tags', 'origin'], repoRoot, 15_000)
        const tags = parseRemoteSemverTags(out)
        if (!tags.length) {
          return {
            ...base,
            latestVersion: undeployed ? sourceRef : null,
            latestCommit: undeployed ? src.shortCommit : null,
            latestSummary: null,
            behindCount: null,
            status: undeployed ? 'undeployed' : 'no-tags',
            updateAvailable: undeployed,
            error: null,
          }
        }
        const top = tags[0]!
        let sourceRelation: 'behind' | 'at-latest' | 'ahead' = 'at-latest'
        if (src.tag) {
          const cmp = compareSemver(top.tag, src.tag)
          sourceRelation = cmp > 0 ? 'behind' : cmp < 0 ? 'ahead' : 'at-latest'
        } else if (src.commit && isSameCommit(top.commit, src.commit)) {
          sourceRelation = 'at-latest'
        } else {
          const isAncestor = await exec('git', ['merge-base', '--is-ancestor', top.commit, 'HEAD'], repoRoot, 5_000)
            .then(() => true)
            .catch(() => false)
          sourceRelation = isAncestor ? 'ahead' : 'behind'
        }

        if (sourceRelation === 'behind') {
          return {
            ...base,
            latestVersion: top.tag,
            latestCommit: top.commit.slice(0, 7),
            latestSummary: null,
            behindCount: null,
            status: 'update-available',
            updateAvailable: true,
            error: null,
          }
        }
        if (undeployed) {
          return {
            ...base,
            latestVersion: sourceRelation === 'at-latest' ? top.tag : sourceRef,
            latestCommit: src.shortCommit ?? top.commit.slice(0, 7),
            latestSummary: null,
            behindCount: 0,
            status: 'undeployed',
            updateAvailable: true,
            error: null,
          }
        }
        return {
          ...base,
          latestVersion: top.tag,
          latestCommit: top.commit.slice(0, 7),
          latestSummary: null,
          behindCount: 0,
          status: sourceRelation === 'ahead' ? 'ahead' : 'up-to-date',
          updateAvailable: false,
          error: null,
        }
      }

      // Preview channel: track origin/main commits
      await exec('git', ['fetch', '--no-tags', 'origin', 'main'], repoRoot, 20_000)
      const latestFull = await exec('git', ['rev-parse', 'origin/main'], repoRoot, 5_000)
      const latestShort = await exec('git', ['rev-parse', '--short', 'origin/main'], repoRoot, 5_000)
      const latestSummary = await exec('git', ['log', '-1', '--format=%s', 'origin/main'], repoRoot, 5_000).catch(() => null)
      const behindRaw = await exec('git', ['rev-list', '--count', 'HEAD..origin/main'], repoRoot, 5_000)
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

      if (undeployed) {
        return {
          ...base,
          latestVersion: src.shortCommit ?? latestShort,
          latestCommit: src.shortCommit ?? latestFull.slice(0, 7),
          latestSummary,
          behindCount: 0,
          status: 'undeployed',
          updateAvailable: true,
          error: null,
        }
      }

      const aheadRaw = await exec('git', ['rev-list', '--count', 'origin/main..HEAD'], repoRoot, 5_000).catch(() => '0')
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
      const msg = error instanceof Error ? error.message : String(error)
      if (undeployed) {
        return {
          ...base,
          latestVersion: sourceRef,
          latestCommit: src.shortCommit,
          latestSummary: null,
          behindCount: null,
          status: 'undeployed',
          updateAvailable: true,
          error: msg,
        }
      }
      return {
        ...base,
        latestVersion: null,
        latestCommit: null,
        latestSummary: null,
        behindCount: null,
        status: 'error',
        updateAvailable: false,
        error: msg,
      }
    }
  }

  const upgrade = async (
    channel: UpdateChannel,
    targetRef?: string | null,
    upgradeOptions?: UpgradeOptions,
  ): Promise<UpgradeResult> => {
    const before = current()
    const src = source()
    if (!existsSync(join(repoRoot, '.git'))) {
      throw new Error('当前运行目录不是 Git 仓库，无法自动升级')
    }
    const dirty = await exec('git', ['status', '--porcelain'], repoRoot, 5_000)
    if (dirty) {
      throw new Error('仓库存在未提交改动，请先清理或暂存后再升级')
    }

    const targetMatchesHead = Boolean(
      targetRef && ((src.commit && isSameCommit(src.commit, targetRef)) || (src.tag && src.tag === targetRef)),
    )
    let deployOnly = targetMatchesHead || (!targetRef && isUndeployed(before, src))
    let fromVersion = deployOnly
      ? (before.shortCommit ?? before.tag ?? before.version)
      : (before.tag ?? `${before.version}${before.shortCommit ? ` (${before.shortCommit})` : ''}`)
    let toVersion: string

    if (deployOnly) {
      toVersion = src.shortCommit ?? src.tag ?? before.version
    } else if (channel === 'stable') {
      await exec('git', ['fetch', '--tags', 'origin'], repoRoot, 30_000)
      const out = await exec('git', ['ls-remote', '--tags', 'origin'], repoRoot, 15_000)
      const tags = parseRemoteSemverTags(out)
      const targetEntry = (targetRef && SEMVER_TAG_RE.test(targetRef) ? tags.find(t => t.tag === targetRef) : null) ?? tags[0]
      const targetTag = targetRef && SEMVER_TAG_RE.test(targetRef) ? targetRef : targetEntry?.tag
      if (!targetTag) {
        throw new Error('远端尚无正式发布 Tag，无法在稳定版通道升级；可切换到「预览版 (main)」通道')
      }
      const alreadyAtTarget = Boolean(src.tag === targetTag || isSameCommit(src.commit, targetEntry?.commit))
      if (alreadyAtTarget) {
        deployOnly = isUndeployed(before, src)
        if (deployOnly) fromVersion = before.shortCommit ?? before.tag ?? before.version
        toVersion = deployOnly ? (src.shortCommit ?? targetTag) : targetTag
      } else {
        await exec('git', ['checkout', '--detach', targetTag], repoRoot, 15_000)
        toVersion = targetTag
      }
    } else {
      await exec('git', ['fetch', 'origin', 'main'], repoRoot, 30_000)
      const originCommit = await exec('git', ['rev-parse', 'origin/main'], repoRoot, 5_000)
      if (isSameCommit(src.commit, originCommit)) {
        deployOnly = isUndeployed(before, src)
        if (deployOnly) fromVersion = before.shortCommit ?? before.tag ?? before.version
        const short = src.shortCommit ?? originCommit.slice(0, 7)
        toVersion = deployOnly ? short : `main (${short})`
      } else {
        await exec('git', ['checkout', 'main'], repoRoot, 15_000)
        await exec('git', ['pull', '--ff-only', 'origin', 'main'], repoRoot, 30_000)
        const afterShort = await exec('git', ['rev-parse', '--short', 'HEAD'], repoRoot, 5_000)
        toVersion = `main (${afterShort})`
      }
    }

    try {
      await exec('pnpm', ['install', '--frozen-lockfile'], repoRoot, 180_000)
    } catch {
      await exec('pnpm', ['install'], repoRoot, 180_000)
    }
    await exec('pnpm', ['run', 'build'], repoRoot, 120_000)

    const canRestart = upgradeOptions?.canRestart ?? options.canRestart
    const blockReason = canRestart ? canRestart() : null
    if (blockReason) {
      return {
        ok: true,
        channel,
        fromVersion,
        toVersion,
        deployOnly,
        restartScheduled: false,
        message: `已构建 ${toVersion}，但当前无法重启（${blockReason}），待板子空闲后重启 boardd 即可生效。`,
      }
    }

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
        deployOnly,
        restartScheduled: true,
        message: deployOnly
          ? `已部署 ${toVersion}，服务即将自动重启。`
          : `已升级到 ${toVersion}，服务即将自动重启。`,
      }
    }

    return {
      ok: true,
      channel,
      fromVersion,
      toVersion,
      deployOnly,
      restartScheduled: false,
      message: `已构建 ${toVersion}，请重启 boardd 进程以生效。`,
    }
  }

  return { current, source, check, upgrade }
}
