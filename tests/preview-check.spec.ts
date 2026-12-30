import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'
import { freePort } from './helpers/ports.ts'

const exec = promisify(execFile)

interface Run { code: number, stdout: string, stderr: string }

async function previewCheck(...args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await exec(process.execPath, ['scripts/preview-check.mjs', ...args])
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code?: number, stdout?: string, stderr?: string }
    return { code: failed.code ?? -1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' }
  }
}

let root: string
let uiDir: string
const assets: string[] = []
const running: Array<() => Promise<void>> = []

/** A UI directory laid out like `dist/builtin/simple-ui`, with the real index.html and a file for each asset it links. */
function buildLikeUi(dir: string) {
  const html = readFileSync('src/ui/index.html', 'utf8')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '..', 'manifest.json'), JSON.stringify({
    id: 'simple-ui', name: 'SimpleUI', ui: { frontend: { version: 1, entry: 'index.html' } },
  }))
  writeFileSync(join(dir, 'index.html'), html)
  for (const match of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (match[1] === './') continue
    const file = join(dir, match[1]!)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '/* asset */\n')
    assets.push(match[1]!)
  }
}

async function start(basePath?: string): Promise<string> {
  const stateDir = mkdtempSync(join(root, 'state-'))
  const db = openDatabase(join(stateDir, 'boards.sqlite'))
  const service = new BoardService(new Bench([]).options(db, { modulesDir: null }))
  const port = await freePort()
  const server = await serve(service, { port, socketPath: join(stateDir, 'boardd.sock'), uiDir, basePath })
  running.push(async () => { await server.close(); service.modulesManager.stopAll(); db.close() })
  return `http://127.0.0.1:${port}`
}

let rootUrl: string
let mountedUrl: string

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'preview-check-'))
  uiDir = join(root, 'simple-ui', 'ui')
  buildLikeUi(uiDir)
  rootUrl = await start()
  mountedUrl = await start('/boardlab-mainline')
})

afterAll(async () => {
  for (const stop of running) await stop()
  rmSync(root, { recursive: true, force: true })
})

describe('preview-check against boardd', () => {
  it('passes at the root and checks every asset index.html links', async () => {
    expect(assets).toContain('main.js')
    const run = await previewCheck(rootUrl)
    expect(run.code, run.stderr).toBe(0)
    for (const path of ['/', ...assets.map(asset => `/${asset}`), '/api/state', '/api/frontends']) {
      expect(run.stdout).toContain(`正常 ${path}\n`)
    }
    expect(run.stdout).toContain(`检查通过：${assets.length + 3} 个地址正常。`)
    expect(run.stdout).not.toContain('/mcp')
  }, 30_000)

  it('passes below a base path', async () => {
    const run = await previewCheck(mountedUrl, '/boardlab-mainline')
    expect(run.code, run.stderr).toBe(0)
    for (const path of ['/', ...assets.map(asset => `/${asset}`), '/api/state', '/api/frontends']) {
      expect(run.stdout).toContain(`正常 /boardlab-mainline${path}\n`)
    }
  }, 30_000)

  it('fails with exit code 1 on a wrong base path', async () => {
    const wrong = await previewCheck(mountedUrl, '/elsewhere')
    expect(wrong.code).toBe(1)
    expect(wrong.stderr).toContain('失败 /elsewhere/：返回 404')
    const missing = await previewCheck(mountedUrl)
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('失败 /：返回 404')
    for (const run of [wrong, missing]) expect(run.stderr).not.toMatch(/\n\s+at /)
  }, 30_000)

  it('fails with exit code 1 when an asset is missing', async () => {
    const gone = assets.find(asset => asset.endsWith('.css'))!
    rmSync(join(uiDir, gone))
    try {
      const run = await previewCheck(rootUrl)
      expect(run.code).toBe(1)
      expect(run.stderr).toContain(`失败 /${gone}：返回 404`)
      expect(run.stderr).toContain('检查未通过：1 个地址失败')
      expect(run.stdout).toContain('正常 /main.js\n')
    } finally {
      writeFileSync(join(uiDir, gone), '/* asset */\n')
    }
  }, 30_000)

  it('fails with exit code 1 when nothing listens on the port', async () => {
    const run = await previewCheck(`http://127.0.0.1:${await freePort()}`)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('失败 /：无法连接：ECONNREFUSED')
    expect(run.stderr).not.toMatch(/\n\s+at /)
  }, 30_000)
})
