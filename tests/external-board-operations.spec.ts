/**
 * Board operations on a board an `external-boards` module serves: each one reaches the module's route with the
 * caller's holder and lease token, returns the module's answer, is recorded, and surfaces the module's error.
 * The module is `fakes/external-board-module.mjs`, installed by link like a local module; it answers 404 to any route
 * the protocol does not have, so a call on the wrong path fails here without the hub's remote-peer module.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { main } from '../src/cli/main.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { BoardsClient, socketPathFor } from '../src/shared/client.ts'
import { getBoardRowMeta } from '../src/ui/features/boards/boardState.ts'
import { freePort } from './helpers/ports.ts'

const BOARD = 'ext-s1'

interface Call { method: string, path: string, holder: string | null, token: string | null, body: Record<string, unknown> | null }

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

async function start(options: { steal?: boolean, permissions?: boolean, connected?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'external-ops-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const moduleDir = join(root, 'fake-lab')
  mkdirSync(moduleDir, { recursive: true })
  copyFileSync(new URL('./fakes/external-board-module.mjs', import.meta.url), join(moduleDir, 'index.mjs'))
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
    id: 'fake-lab', name: 'Fake Lab', category: 'lab', version: '0.1.0',
    entry: [
      process.execPath, 'index.mjs',
      ...options.steal === false ? ['--no-steal'] : [],
      ...options.permissions === false ? ['--no-permissions'] : [],
      ...options.connected === false ? ['--disconnected'] : [],
    ].join(' '),
    contracts: [], capabilities: ['external-boards'],
  }))
  const db = openDatabase(join(root, 'boards.sqlite'))
  const service = new BoardService({
    db,
    modulesDir: null,
    managedModulesDir: join(root, 'modules'),
    stateDir: root,
    hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
  })
  cleanups.push(async () => {
    await service.modulesManager.stopAll()
    db.close()
  })
  const installed = await service.installModule('user:troy', { localPath: moduleDir, mode: 'link' })
  expect(installed.enabled).toBe(true)
  await waitFor(() => service.boards().some(board => board.name === BOARD), 'the module to publish its board')
  const socketPath = service.modulesManager.findExternalBoard(BOARD)!.bridge.socketPath

  /** Every call the module received since the last `take()`, leaving out board snapshots and the event stream. */
  let seen = 0
  const take = async (): Promise<Call[]> => {
    const all = await new Promise<Call[]>((resolve, reject) => {
      request({ socketPath, path: '/calls' }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => resolve(JSON.parse(text)))
      }).on('error', reject).end()
    })
    const fresh = all.slice(seen)
    seen = all.length
    return fresh.filter(call => call.path !== '/boards' && call.path !== '/events')
  }
  /** The board's actions in boardd's history, oldest first, as `kind actor ok`. */
  const recorded = () => service.detail(BOARD).actions.slice().reverse().map(action => `${action.kind} ${action.actor} ${action.ok}`)
  await take()
  return { service, take, recorded, root }
}

/** Serves `service` on `root`'s socket, as `boards serve` does, for the HTTP API and the CLI. */
async function serveOn(service: BoardService, root: string): Promise<void> {
  const server = await serve(service, { port: await freePort(), socketPath: socketPathFor(root), uiDir: null })
  cleanups.push(() => server.close())
}

/** Runs the `boards` CLI on `root` as `holder` and gives what it printed, or the error it ended with. */
async function cli(root: string, holder: string, args: string[]): Promise<string> {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { lines.push(parts.join(' ')) })
  try {
    await main([...args, '--state-dir', root, '--as', holder])
    return lines.join('\n')
  } catch (error) {
    return `错误：${(error as Error).message}`
  } finally {
    log.mockRestore()
  }
}

const post = (path: string, holder: string, body: Record<string, unknown>): Call => ({
  method: 'POST', path, holder, token: (body.token as string | null | undefined) ?? null, body: { board: BOARD, ...body },
})

describe('operations on an external board', () => {
  it('locks, queues, unqueues, steals and unlocks through the module as the caller', async () => {
    const { service, take, recorded } = await start()

    const troy = await service.lock(BOARD, 'user:troy', '调内核')
    expect(troy).toMatchObject({ token: 'token-1', gateToken: 'gate-1', queued: null, lease: { holder: 'user:troy', purpose: '调内核' } })
    expect(await take()).toEqual([post('/boards/lock', 'user:troy', { holder: 'user:troy', purpose: '调内核', queue: 'none' })])
    await waitFor(() => service.board(BOARD).lease?.holder === 'user:troy', 'the lease to show')

    await expect(service.lock(BOARD, 'user:bob', '测试')).rejects.toMatchObject({ code: 'locked', message: `${BOARD} 正被 user:troy 使用` })
    expect(await take()).toEqual([post('/boards/lock', 'user:bob', { holder: 'user:bob', purpose: '测试', queue: 'none' })])

    expect(await service.lock(BOARD, 'user:bob', '测试', { queue: 'join' })).toEqual({ lease: null, token: null, gateToken: null, queued: { position: 1 } })
    expect(await take()).toEqual([post('/boards/lock', 'user:bob', { holder: 'user:bob', purpose: '测试', queue: 'join' })])

    await service.unqueueTarget(BOARD, 'user:bob')
    expect(await take()).toEqual([post('/boards/unqueue', 'user:bob', { holder: 'user:bob' })])
    await expect(service.unqueueTarget(BOARD, 'user:bob')).rejects.toMatchObject({ code: 'not-found', message: 'user:bob 没有在排队' })
    await take()

    const carol = await service.stealTarget(BOARD, 'user:carol', '紧急修复')
    expect(carol).toMatchObject({ token: 'token-2', lease: { holder: 'user:carol', purpose: '抢锁' } })
    expect(await take()).toEqual([post('/boards/steal', 'user:carol', { holder: 'user:carol', reason: '紧急修复', purpose: '抢锁' })])
    await expect(service.stealTarget(BOARD, 'user:carol', '再抢')).rejects.toMatchObject({ code: 'conflict', message: '你已经持有这把锁' })
    expect(await take()).toEqual([])

    // The lease token troy had is worth nothing after the steal.
    await expect(service.unlockTarget(BOARD, { holder: 'user:troy', token: troy.token })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    expect(await take()).toEqual([post('/boards/unlock', 'user:troy', { holder: 'user:troy', token: 'token-1' })])
    await service.unlockTarget(BOARD, { holder: 'user:carol', token: carol.token })
    expect(await take()).toEqual([post('/boards/unlock', 'user:carol', { holder: 'user:carol', token: 'token-2' })])
    await waitFor(() => service.board(BOARD).lease === null, 'the lease to end')

    expect(recorded()).toEqual(['lock user:troy true', 'queue user:bob true', 'unqueue user:bob true', 'steal user:carol true', 'unlock user:carol true'])
  }, 20_000)

  it('refuses stealing without calling the module when the remote permissions lack steal or the lab is offline', async () => {
    const cases = [
      { options: { steal: false }, message: '这块板不支持抢锁' },
      { options: { permissions: false }, message: '这块板不支持抢锁' },
      { options: { connected: false }, message: '远端节点未连接，不能抢锁' },
    ]
    for (const { options, message } of cases) {
      const { service, take, recorded, root } = await start(options)
      expect(getBoardRowMeta(service.board(BOARD), [], 'user:carol').canSteal).toBe(false)
      await expect(service.stealTarget(BOARD, 'user:carol', '紧急修复')).rejects.toMatchObject({ code: 'forbidden', message })

      await serveOn(service, root)
      await expect(new BoardsClient(socketPathFor(root), 'user:carol').steal(BOARD, '紧急修复')).rejects.toMatchObject({ status: 403, code: 'forbidden', message })
      expect(await cli(root, 'user:carol', ['steal', BOARD, '--reason', '紧急修复'])).toBe(`错误：${message}`)
      expect(await take()).toEqual([])
      expect(recorded()).toEqual([])
      expect(service.board(BOARD).lease).toBeNull()
    }
  }, 30_000)

  it('refuses a steal by the holder of the lease without calling the module or writing the history', async () => {
    const { service, take, recorded, root } = await start()
    expect(getBoardRowMeta(service.board(BOARD), [], 'user:carol').canSteal).toBe(true)
    await service.lock(BOARD, 'user:carol', '调内核')
    await waitFor(() => service.board(BOARD).lease?.holder === 'user:carol', 'the lease to show')
    await take()

    await expect(service.stealTarget(BOARD, 'user:carol', '再抢')).rejects.toMatchObject({ code: 'conflict', message: '你已经持有这把锁' })
    await serveOn(service, root)
    await expect(new BoardsClient(socketPathFor(root), 'user:carol').steal(BOARD, '再抢')).rejects.toMatchObject({ status: 409, code: 'conflict', message: '你已经持有这把锁' })
    expect(await cli(root, 'user:carol', ['steal', BOARD, '--reason', '再抢'])).toBe('错误：你已经持有这把锁')
    expect(await take()).toEqual([])
    expect(recorded()).toEqual(['lock user:carol true'])
  }, 20_000)

  it('resets, enters download mode and sends text with the lease token and fails with the module\'s error', async () => {
    const { service, take, recorded } = await start()
    const { token } = await service.lock(BOARD, 'user:troy', '调内核')
    await take()
    const caller = { holder: 'user:troy', token }

    await service.reset(BOARD, caller)
    expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token })])
    await service.fastboot(BOARD, caller)
    expect(await take()).toEqual([post('/boards/fastboot', 'user:troy', { holder: 'user:troy', token })])
    expect(await service.send(BOARD, caller, { text: 'uname -a', wait: 'Linux', timeoutMs: 500 })).toEqual({ output: 'echo:uname -a', matched: true })
    expect(await take()).toEqual([post('/boards/send', 'user:troy', { holder: 'user:troy', token, text: 'uname -a', wait: 'Linux', timeoutMs: 500 })])
    expect(recorded()).toEqual(['lock user:troy true', 'reset user:troy true', 'fastboot user:troy true', 'send user:troy true'])
    expect(service.detail(BOARD).actions[0]).toMatchObject({ kind: 'send', detail: 'die0: uname -a', message: '匹配' })

    const stranger = { holder: 'user:bob', token: 'not-the-token' }
    await expect(service.reset(BOARD, stranger)).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    await expect(service.fastboot(BOARD, stranger)).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    await expect(service.send(BOARD, stranger, { text: 'reboot' })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    expect((await take()).map(call => `${call.path} ${call.holder} ${call.token}`)).toEqual([
      '/boards/reset user:bob not-the-token', '/boards/fastboot user:bob not-the-token', '/boards/send user:bob not-the-token',
    ])
    expect(recorded()).toHaveLength(4)
  }, 20_000)

  it('lets the lease holder act through boardd without a token once boardd holds the module lease', async () => {
    const { service, take } = await start()
    const { token } = await service.lock(BOARD, 'user:troy', '调内核')
    expect(token).toBe('token-1')
    await take()

    // The page names only its holder; boardd sends the token the module gave it for that lease.
    await service.reset(BOARD, { holder: 'user:troy' })
    expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: 'token-1' })])
    // A holder that is not the lease holder gets no token, so the module refuses it.
    await expect(service.reset(BOARD, { holder: 'user:bob' })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    expect(await take()).toEqual([post('/boards/reset', 'user:bob', { holder: 'user:bob', token: null })])

    await service.unlockTarget(BOARD, { holder: 'user:troy' })
    expect(await take()).toEqual([post('/boards/unlock', 'user:troy', { holder: 'user:troy', token: 'token-1' })])
    await waitFor(() => service.board(BOARD).lease === null, 'the lease to end')
    // The remembered token goes with the lease.
    await expect(service.reset(BOARD, { holder: 'user:troy' })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: null })])
  }, 20_000)

  it('reads the download port, the log and the console from the module and fails with its error', async () => {
    const { service, take } = await start()

    expect(await service.fastbootStatus(BOARD)).toEqual({ board: BOARD, die: 'die0', present: true, usbPath: '2-1.4', usbId: '361c:1001', serial: 'sn-1', product: 'fake-k1' })
    expect(await service.log(BOARD, undefined, 1)).toEqual(['boot 2'])
    const session = await service.openConsole(BOARD)
    expect(session.history).toEqual(['boot 1', 'boot 2'])
    session.close()
    expect((await take()).map(call => `${call.method} ${call.path}`)).toEqual([
      `GET /boards/fastboot/status?board=${BOARD}`, `GET /boards/log?board=${BOARD}&lines=1`, `GET /boards/console?board=${BOARD}`,
    ])

    await expect(service.fastbootStatus(BOARD, 'die9')).rejects.toMatchObject({ code: 'not-found', message: `没有 ${BOARD}.die9` })
    await expect(service.log(BOARD, 'die9')).rejects.toMatchObject({ code: 'not-found', message: `没有 ${BOARD}.die9` })
    await expect(service.openConsole(BOARD, 'die9')).rejects.toMatchObject({ code: 'not-found', message: `没有 ${BOARD}.die9` })
    expect((await take()).map(call => call.path)).toEqual([
      `/boards/fastboot/status?board=${BOARD}&die=die9`, `/boards/log?board=${BOARD}&lines=200&die=die9`, `/boards/console?board=${BOARD}&die=die9`,
    ])
  }, 20_000)
})
