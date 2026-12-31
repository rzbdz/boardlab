/** Runs a real boardd HTTP server against fake hardware and a temporary state directory for live UI checks. */
import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as createNetServer, type Server as NetServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import type { CurrentBuildInfo, SourceBuildInfo, UpdateCheckResult, UpdateDriver } from '../src/server/updates.ts'
import { isPerson } from '../src/shared/holder.ts'
import { compareSemver } from '../src/shared/semver.ts'
import type { UpdateChannel, UpgradeResult } from '../src/shared/types.ts'
import { Bench } from '../tests/fakes/bench.ts'
import { createPreviewHub } from './preview-modules.ts'
import { k3BootLines, k3ResetChunk, PREVIEW_DEFAULT_NAMES, PREVIEW_WIRING, seedPreview } from './preview-seed.ts'

const DEFAULT_PREVIEW_PORT = 38128
const LIVE_BOARDD_PORT = 38127

function parsePreviewArgs(argv: string[]): { port: number, host: string, undeployed: boolean } {
  let port = DEFAULT_PREVIEW_PORT
  let host = '127.0.0.1'
  let undeployed = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') continue
    if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[++i])
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length))
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[++i]!
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length)
    } else if (arg === '--undeployed') {
      undeployed = true
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: pnpm run preview -- --port <n> [--host <addr>] [--undeployed]')
      process.exit(0)
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口不合法：${port}`)
  }
  if (port === LIVE_BOARDD_PORT) {
    throw new Error(`预览服务不能使用正式 boardd 端口 ${LIVE_BOARDD_PORT}，请指定其他端口`)
  }
  return { port, host, undeployed }
}

async function startBenchBridge(sockPath: string, bench: Bench): Promise<NetServer> {
  if (existsSync(sockPath)) unlinkSync(sockPath)
  const server = createNetServer(socket => {
    let buf = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const msg = JSON.parse(trimmed) as { slot?: number, action?: 'reset' | 'fastboot' }
          if (typeof msg.slot === 'number' && (msg.action === 'reset' || msg.action === 'fastboot')) {
            bench.press(msg.slot, msg.action)
          }
        } catch {}
        socket.end('ok\n')
      }
    })
  })
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(sockPath, resolveListen)
  })
  return server
}

interface PreviewUpdateController extends UpdateDriver {
  releaseTag(): string
  clearTags(): void
  pushCommit(): { sha: string, summary: string }
  reset(): void
}

function createPreviewUpdateDriver(initialUndeployed = false): PreviewUpdateController {
  const BASE_VERSION = '0.1.0'
  const BASE_COMMIT = initialUndeployed ? 'a0e37fb' : 'f4b05e8'
  const SOURCE_COMMIT = initialUndeployed ? 'e372af2' : BASE_COMMIT
  const BASE_SUMMARY = 'fix: preserve module sheet state across SSE refreshes'

  let currentVersion = BASE_VERSION
  let currentCommit = BASE_COMMIT
  let currentTag: string | null = null
  let sourceCommit = SOURCE_COMMIT
  let sourceTag: string | null = null
  let remoteTags: Array<{ tag: string, commit: string }> = []
  let mainCommits: Array<{ sha: string, summary: string }> = initialUndeployed
    ? [
        { sha: BASE_COMMIT, summary: BASE_SUMMARY },
        { sha: SOURCE_COMMIT, summary: 'feat: distinguish running build from checkout HEAD' },
      ]
    : [{ sha: BASE_COMMIT, summary: BASE_SUMMARY }]
  let commitSeq = 0

  function makeSha(): string {
    commitSeq += 1
    return `a1b${commitSeq.toString(16).padStart(4, '0')}`
  }

  function highestTag(): { tag: string, commit: string } | null {
    if (!remoteTags.length) return null
    return [...remoteTags].sort((a, b) => compareSemver(b.tag, a.tag))[0] ?? null
  }

  function nextTagName(): string {
    const top = highestTag()?.tag ?? currentTag ?? `v${currentVersion}`
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(top)
    if (!m) return 'v0.1.1'
    return `v${Number(m[1])}.${Number(m[2])}.${Number(m[3]) + 1}`
  }

  return {
    current(): CurrentBuildInfo {
      return {
        version: currentVersion,
        commit: currentCommit,
        shortCommit: currentCommit,
        tag: currentTag,
        builtAt: null,
      }
    },

    source(): SourceBuildInfo {
      return {
        commit: sourceCommit,
        shortCommit: sourceCommit,
        tag: sourceTag,
      }
    },

    async check(channel: UpdateChannel): Promise<UpdateCheckResult> {
      const undeployed = currentCommit !== sourceCommit
      if (channel === 'stable') {
        const latest = highestTag()
        if (!latest) {
          return {
            channel,
            currentVersion,
            currentCommit,
            currentTag,
            latestVersion: undeployed ? (sourceTag ?? sourceCommit) : null,
            latestCommit: undeployed ? sourceCommit : null,
            latestSummary: null,
            behindCount: null,
            status: undeployed ? 'undeployed' : 'no-tags',
            updateAvailable: undeployed,
            error: null,
          }
        }
        const updateAvailable = sourceTag
          ? compareSemver(latest.tag, sourceTag) > 0
          : compareSemver(latest.tag, currentVersion) > 0 && latest.commit !== sourceCommit
        if (updateAvailable) {
          return {
            channel,
            currentVersion,
            currentCommit,
            currentTag,
            latestVersion: latest.tag,
            latestCommit: latest.commit,
            latestSummary: `稳定版发布 ${latest.tag}`,
            behindCount: null,
            status: 'update-available',
            updateAvailable: true,
            error: null,
          }
        }
        return {
          channel,
          currentVersion,
          currentCommit,
          currentTag,
          latestVersion: latest.tag,
          latestCommit: sourceCommit,
          latestSummary: `稳定版发布 ${latest.tag}`,
          behindCount: 0,
          status: undeployed ? 'undeployed' : 'up-to-date',
          updateAvailable: undeployed,
          error: null,
        }
      }

      const curIdx = mainCommits.findIndex(item => item.sha === sourceCommit)
      const latest = mainCommits[mainCommits.length - 1]!
      const behindCount = curIdx >= 0 ? Math.max(0, mainCommits.length - 1 - curIdx) : Math.max(1, mainCommits.length - 1)
      if (behindCount > 0) {
        return {
          channel,
          currentVersion,
          currentCommit,
          currentTag,
          latestVersion: latest.sha,
          latestCommit: latest.sha,
          latestSummary: latest.summary,
          behindCount,
          status: 'update-available',
          updateAvailable: true,
          error: null,
        }
      }
      return {
        channel,
        currentVersion,
        currentCommit,
        currentTag,
        latestVersion: latest.sha,
        latestCommit: sourceCommit,
        latestSummary: latest.summary,
        behindCount: 0,
        status: undeployed ? 'undeployed' : 'up-to-date',
        updateAvailable: undeployed,
        error: null,
      }
    },

    async upgrade(channel: UpdateChannel, targetRef?: string | null): Promise<UpgradeResult> {
      const undeployed = currentCommit !== sourceCommit
      const targetMatchesSource = Boolean(targetRef && (targetRef === sourceCommit || targetRef === sourceTag))
      if (undeployed && (targetMatchesSource || !targetRef)) {
        const fromVersion = currentCommit
        const toVersion = sourceCommit
        currentCommit = sourceCommit
        currentTag = sourceTag
        return {
          ok: true,
          channel,
          fromVersion,
          toVersion,
          deployOnly: true,
          restartScheduled: false,
          message: `已模拟部署 ${toVersion}（预览模式不重启进程）`,
        }
      }

      const fromVersion = currentTag ?? `v${currentVersion}`
      if (channel === 'stable') {
        const target = (targetRef ? remoteTags.find(item => item.tag === targetRef) : null) ?? highestTag()
        if (!target) {
          throw new Error('当前没有可升级的稳定版 Tag，请先在 Debug 页发布新 Tag 或切换到预览版')
        }
        currentTag = target.tag
        currentVersion = target.tag.replace(/^v/, '')
        currentCommit = target.commit
        sourceTag = target.tag
        sourceCommit = target.commit
        return {
          ok: true,
          channel,
          fromVersion,
          toVersion: target.tag,
          restartScheduled: false,
          message: `已模拟升级至稳定版 ${target.tag}（预览模式不重启进程）`,
        }
      }

      const latest = mainCommits[mainCommits.length - 1]!
      currentCommit = latest.sha
      currentTag = null
      sourceCommit = latest.sha
      sourceTag = null
      return {
        ok: true,
        channel,
        fromVersion: `${fromVersion} (${BASE_COMMIT})`,
        toVersion: latest.sha,
        restartScheduled: false,
        message: `已模拟升级至 main (${latest.sha})（预览模式不重启进程）`,
      }
    },

    releaseTag(): string {
      const tag = nextTagName()
      const sha = makeSha()
      mainCommits.push({ sha, summary: `release: ${tag}` })
      remoteTags.push({ tag, commit: sha })
      return tag
    },

    clearTags(): void {
      remoteTags = []
      currentTag = null
      sourceTag = null
    },

    pushCommit(): { sha: string, summary: string } {
      const sha = makeSha()
      const item = { sha, summary: `feat: preview commit #${commitSeq}（模拟 main 分支更新）` }
      mainCommits.push(item)
      return item
    },

    reset(): void {
      currentVersion = BASE_VERSION
      currentCommit = BASE_COMMIT
      currentTag = null
      sourceCommit = SOURCE_COMMIT
      sourceTag = null
      remoteTags = []
      mainCommits = initialUndeployed
        ? [
            { sha: BASE_COMMIT, summary: BASE_SUMMARY },
            { sha: SOURCE_COMMIT, summary: 'feat: distinguish running build from checkout HEAD' },
          ]
        : [{ sha: BASE_COMMIT, summary: BASE_SUMMARY }]
      commitSeq = 0
    },
  }
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

export async function main(argv: string[]): Promise<void> {
  const { port, host, undeployed } = parsePreviewArgs(argv)
  const stateDir = mkdtempSync(join(tmpdir(), 'boardlab-preview-'))
  const cleanupDir = () => {
    try { rmSync(stateDir, { recursive: true, force: true }) } catch {}
  }

  let db: ReturnType<typeof openDatabase> | null = null
  let service: BoardService | null = null
  let benchServer: NetServer | null = null
  let running: Awaited<ReturnType<typeof serve>> | null = null
  let closing = false

  const shutdown = async (exitCode: number) => {
    if (closing) return
    closing = true
    try { service?.stopModuleAutoSync() } catch {}
    try { service?.modulesManager.stopAll() } catch {}
    try { await running?.close() } catch {}
    if (benchServer) {
      await new Promise<void>(done => { benchServer!.close(() => done()) })
    }
    try { db?.close() } catch {}
    cleanupDir()
    process.exit(exitCode)
  }

  process.once('SIGINT', () => { void shutdown(0) })
  process.once('SIGTERM', () => { void shutdown(0) })

  try {
    const benchSockPath = join(stateDir, 'bench.sock')
    let benchRef: Bench
    const bench = new Bench(PREVIEW_WIRING, {
      defaultNames: PREVIEW_DEFAULT_NAMES,
      consoleHistory: k3BootLines,
      resetLog: link => k3ResetChunk(benchRef.alias(link)),
    })
    benchRef = bench
    benchServer = await startBenchBridge(benchSockPath, bench)

    const hub = createPreviewHub(stateDir, benchSockPath)
    db = openDatabase(join(stateDir, 'boards.sqlite'))

    let clockOffset = 0
    const localUser = `user:${userInfo().username}`
    const previewUpdateDriver = createPreviewUpdateDriver(undeployed)

    service = new BoardService({
      ...bench.options(db, { providers: [] }),
      modulesDir: null,
      managedModulesDir: join(stateDir, 'modules'),
      now: () => Date.now() + clockOffset,
      bootTiming: { firstMs: 0, laterMs: 0, waitMs: 5, pollMs: 1, fastbootSettleMs: 0 },
      scanTiming: { windowMs: 20, quietMs: 5, settleMaxMs: 60, minorMs: 20, rounds: 2 },
      updateDriver: previewUpdateDriver,
      previewDebug: true,
    })

    await seedPreview({
      service,
      db,
      bench,
      hub,
      stateDir,
      localUser,
      setNow: ms => { clockOffset = ms === null ? 0 : ms - Date.now() },
    })
    // The example version 2 frontend (tests/fakes/frontend-example): ?frontend=frontend-example or 设置 → 工作台外观.
    await service.installModule(localUser, { localPath: resolve('tests/fakes/frontend-example'), mode: 'link' })
    if (undeployed) {
      await service.setUpdateChannel(localUser, 'preview')
    } else {
      await service.checkBoardlabUpdateQuiet()
    }
    service.startModuleAutoSync()

    const svc = service
    const extraHandler = async (
      request: IncomingMessage,
      response: ServerResponse,
      caller: { holder: string, local: boolean },
    ): Promise<boolean> => {
      const pathname = new URL(request.url ?? '/', 'http://boardd').pathname
      if (request.method !== 'POST' || !pathname.startsWith('/api/preview/debug/')) return false
      const action = pathname.slice('/api/preview/debug/'.length)
      const body = await readJsonBody(request)
      try {
        if (action === 'boardlab-release-tag') {
          const tag = previewUpdateDriver.releaseTag()
          const updates = await svc.checkUpdates(caller.holder, { syncSources: false })
          sendJson(response, 200, { ok: true, tag, updates })
          return true
        }
        if (action === 'boardlab-clear-tags') {
          previewUpdateDriver.clearTags()
          const updates = await svc.checkUpdates(caller.holder, { syncSources: false })
          sendJson(response, 200, { ok: true, updates })
          return true
        }
        if (action === 'boardlab-push-commit') {
          const commit = previewUpdateDriver.pushCommit()
          const updates = await svc.checkUpdates(caller.holder, { syncSources: false })
          sendJson(response, 200, { ok: true, commit, updates })
          return true
        }
        if (action === 'module-bump') {
          const ids = body.all === true
            ? svc.modules().map(m => m.manifest.id)
            : typeof body.id === 'string' && body.id
              ? [body.id]
              : undefined
          const bumped = hub.bumpModules(ids)
          await svc.syncModuleSources(caller.holder)
          sendJson(response, 200, { ok: true, bumped, updates: svc.updatesSummary() })
          return true
        }
        if (action === 'locks-lock-one') {
          const target = svc.boards().find(b => b.lease === null)
          if (!target) {
            sendJson(response, 200, { ok: true, message: '所有板子均已持锁' })
            return true
          }
          await svc.lock(target.name, 'user:debug-sim', '预览模式测试持锁阻断升级')
          sendJson(response, 200, { ok: true, board: target.name })
          return true
        }
        if (action === 'locks-unlock-all') {
          const allBoards = svc.boards()
          for (const b of allBoards) {
            for (const w of b.waiters) {
              await svc.unqueueTarget(b.name, w.holder)
            }
          }
          const locked = svc.boards().filter(b => b.lease !== null)
          for (const b of locked) {
            const holder = b.lease!.holder
            if (isPerson(holder)) {
              await svc.unlockTarget(b.name, { holder })
            } else {
              const stolen = await svc.stealTarget(b.name, 'user:debug-sim', '预览模式一键释放全部锁')
              await svc.unlockTarget(b.name, { holder: 'user:debug-sim', token: stolen.token })
            }
          }
          sendJson(response, 200, { ok: true, unlocked: locked.map(b => b.name) })
          return true
        }
        if (action === 'reset') {
          previewUpdateDriver.reset()
          hub.resetRegistry()
          svc.ignoreUpdates(caller.holder, { scope: 'clear' })
          await svc.setUpdateChannel(caller.holder, 'stable')
          await svc.syncModuleSources(caller.holder)
          const updates = await svc.checkUpdates(caller.holder, { syncSources: false })
          sendJson(response, 200, { ok: true, updates })
          return true
        }
        sendJson(response, 404, { error: `未知 Debug 操作：${action}` })
        return true
      } catch (err) {
        sendJson(response, 500, { error: (err as Error).message })
        return true
      }
    }

    const uiDir = resolve('dist/builtin/simple-ui/ui')
    const extraHosts = host && host !== '127.0.0.1' ? [host] : []
    running = await serve(service, {
      port,
      hosts: extraHosts,
      socketPath: join(stateDir, 'boardd.sock'),
      uiDir: existsSync(uiDir) ? uiDir : null,
      extraHandler,
    })

    const urls = ['127.0.0.1', ...extraHosts].map(addr => `http://${addr}:${port}`)
    console.log(`Preview ready at ${urls.join(' , ')}`)
    console.log(`Temp state dir: ${stateDir} (deleted on exit)`)
    console.log(`Local sample module: ${hub.localSampleDir}`)
  } catch (err) {
    console.error(err)
    await shutdown(1)
  }
}
