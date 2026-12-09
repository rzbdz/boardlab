/** Runs a real boardd HTTP server against fake hardware and a temporary state directory for live UI checks. */
import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { createServer as createNetServer, type Server as NetServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from '../tests/fakes/bench.ts'
import { createPreviewHub } from './preview-modules.ts'
import { k3BootLines, k3ResetChunk, PREVIEW_DEFAULT_NAMES, PREVIEW_WIRING, seedPreview } from './preview-seed.ts'

const DEFAULT_PREVIEW_PORT = 38128
const LIVE_BOARDD_PORT = 38127

function parsePreviewArgs(argv: string[]): { port: number, host: string } {
  let port = DEFAULT_PREVIEW_PORT
  let host = '127.0.0.1'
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
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: pnpm run preview -- --port <n> [--host <addr>]')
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
  return { port, host }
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

export async function main(argv: string[]): Promise<void> {
  const { port, host } = parsePreviewArgs(argv)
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

    service = new BoardService({
      ...bench.options(db, { firmwareDir: resolve('firmware') }),
      modulesDir: null,
      managedModulesDir: join(stateDir, 'modules'),
      labs: {},
      now: () => Date.now() + clockOffset,
      bootTiming: { firstMs: 0, laterMs: 0, waitMs: 5, pollMs: 1, fastbootSettleMs: 0 },
      scanTiming: { windowMs: 20, quietMs: 5, settleMaxMs: 60, minorMs: 20, rounds: 2 },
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
    service.startModuleAutoSync()

    const uiDir = resolve('dist/ui')
    const extraHosts = host && host !== '127.0.0.1' ? [host] : []
    running = await serve(service, {
      port,
      hosts: extraHosts,
      socketPath: join(stateDir, 'boardd.sock'),
      uiDir: existsSync(uiDir) ? uiDir : null,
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
