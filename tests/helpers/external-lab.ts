/**
 * A boardd service with `fakes/external-board-module.mjs` installed by link as the module `fake-lab`, for the tests of
 * boards an `external-boards` module serves. Options pick the module's flags and whether it declares `lease-tokens`;
 * starting again on the same `root` is a restart of boardd with the same state directory.
 */
import { expect } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openDatabase } from '../../src/server/db.ts'
import { BoardService } from '../../src/server/service.ts'

export const BOARD = 'ext-s1'
export const MODULE = 'fake-lab'

export interface Call { method: string, path: string, holder: string | null, token: string | null, body: Record<string, unknown> | null }

export interface LabOptions {
  steal?: boolean
  permissions?: boolean
  connected?: boolean
  /** Declare the `lease-tokens` capability. */
  leaseTokens?: boolean
  /** The lab knows only holders with this prefix (`--wrap`). */
  wrap?: string
  /** An existing state directory: start boardd again on it instead of installing the module. */
  root?: string
}

export async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

export async function startLab(cleanups: Array<() => void | Promise<void>>, options: LabOptions = {}) {
  const fresh = !options.root
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'external-ops-'))
  if (fresh) cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const moduleDir = join(root, MODULE)
  mkdirSync(moduleDir, { recursive: true })
  copyFileSync(new URL('../fakes/external-board-module.mjs', import.meta.url), join(moduleDir, 'index.mjs'))
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
    id: MODULE, name: 'Fake Lab', category: 'lab', version: '0.1.0',
    entry: [
      process.execPath, 'index.mjs',
      ...options.steal === false ? ['--no-steal'] : [],
      ...options.permissions === false ? ['--no-permissions'] : [],
      ...options.connected === false ? ['--disconnected'] : [],
      ...options.wrap ? ['--wrap', options.wrap] : [],
    ].join(' '),
    contracts: [], capabilities: ['external-boards', ...options.leaseTokens ? ['lease-tokens'] : []],
  }))
  const db = openDatabase(join(root, 'boards.sqlite'))
  const service = new BoardService({
    db,
    modulesDir: null,
    managedModulesDir: join(root, 'modules'),
    stateDir: root,
    hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
  })
  let stopped = false
  /** Stops the module processes and closes the database, as boardd does when it stops. */
  const stop = async () => {
    if (stopped) return
    stopped = true
    await service.modulesManager.stopAll()
    db.close()
  }
  cleanups.push(stop)
  if (fresh) {
    const installed = await service.installModule('user:troy', { localPath: moduleDir, mode: 'link' })
    expect(installed.enabled).toBe(true)
  }
  await waitFor(() => service.boards().some(board => board.name === BOARD), 'the module to publish its board')
  const socketPath = service.modulesManager.findExternalBoard(BOARD)!.bridge.socketPath

  /** Every call the module received since the last `take()`, leaving out board snapshots and the event stream. */
  let seen = 0
  let pid = 0
  const take = async (): Promise<Call[]> => {
    const answer = await new Promise<{ pid: number, calls: Call[] }>((resolve, reject) => {
      request({ socketPath, path: '/calls' }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => resolve(JSON.parse(text)))
      }).on('error', reject).end()
    })
    // A module that was started again counts its calls from the start.
    if (answer.pid !== pid) [pid, seen] = [answer.pid, 0]
    const all = answer.calls
    const fresh = all.slice(seen)
    seen = all.length
    return fresh.filter(call => call.path !== '/boards' && call.path !== '/events')
  }
  /** Somebody uses the lab directly, not through boardd: `holder` takes a new lease there, `null` frees the board. */
  const lab = (holder: string | null) => new Promise<void>((resolve, reject) => {
    const body = JSON.stringify({ holder })
    request({ socketPath, method: 'POST', path: '/lab', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, response => {
      response.resume()
      response.on('end', () => resolve())
    }).on('error', reject).end(body)
  })
  /** The lab's own state, as the module keeps it in its data directory. */
  const labState = () => JSON.parse(readFileSync(join(dirname(socketPath), 'lab.json'), 'utf8'))
  /** The board's actions in boardd's history, oldest first, as `kind actor ok`. */
  const recorded = () => service.detail(BOARD).actions.slice().reverse().map(action => `${action.kind} ${action.actor} ${action.ok}`)
  await take()
  return { service, take, lab, labState, recorded, root, db, stop }
}

export const post = (path: string, holder: string, body: Record<string, unknown>): Call => ({
  method: 'POST', path, holder, token: (body.token as string | null | undefined) ?? null, body: { board: BOARD, ...body },
})
