/**
 * Board operations on a board an `external-boards` module serves: each one reaches the module's route with the
 * caller's holder and lease token, returns the module's answer, is recorded, and surfaces the module's error.
 * The module is `fakes/external-board-module.mjs`, installed by link like a local module; it answers 404 to any route
 * the protocol does not have, so a call on the wrong path fails here without the hub's remote-peer module.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main } from '../src/cli/main.ts'
import { serve } from '../src/server/http.ts'
import type { BoardService } from '../src/server/service.ts'
import type { BoardEvent } from '../src/shared/types.ts'
import { BoardsClient, socketPathFor } from '../src/shared/client.ts'
import { getBoardRowMeta } from '../src/ui/features/boards/boardState.ts'
import { BOARD, post, startLab, waitFor, type LabOptions } from './helpers/external-lab.ts'
import { freePort } from './helpers/ports.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

const start = (options: LabOptions = {}) => startLab(cleanups, options)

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

  it('works with a lab that knows only its own wrapped holders when the module wraps and unwraps them', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { service, take, recorded, labState } = await start({ wrap: 'boardlab:' })
    const seen: BoardEvent[] = []
    service.events.on('event', (event: BoardEvent) => seen.push(event))

    const troy = await service.lock(BOARD, 'user:troy', '调内核')
    expect(troy.lease).toMatchObject({ holder: 'user:troy' })
    await service.lock(BOARD, 'user:bob', '排队', { queue: 'join' })
    expect(labState()).toMatchObject({ lease: { holder: 'boardlab:user:troy' }, waiters: [{ holder: 'boardlab:user:bob' }] })
    expect(service.board(BOARD).lease?.holder).toBe('user:troy')
    expect(getBoardRowMeta(service.board(BOARD), [], 'user:troy')).toMatchObject({ mine: true, stateLabel: '你在用，1 人排队' })
    expect(getBoardRowMeta(service.board(BOARD), [], 'user:bob')).toMatchObject({ mine: false, queuePosition: 0 })

    await service.unlockTarget(BOARD, { holder: 'user:troy', token: troy.token })
    await waitFor(() => seen.some(event => event.type === 'lease-granted'), 'bob to be promoted')
    expect(seen.find(event => event.type === 'lease-granted')).toEqual({ type: 'lease-granted', board: BOARD, holder: 'user:bob' })
    expect(getBoardRowMeta(service.board(BOARD), [], 'user:bob')).toMatchObject({ mine: true })

    const carol = await service.stealTarget(BOARD, 'user:carol', '紧急修复')
    expect(carol.lease).toMatchObject({ holder: 'user:carol' })
    await waitFor(() => seen.some(event => event.type === 'lease-stolen'), 'the steal to be reported')
    expect(seen.find(event => event.type === 'lease-stolen')).toEqual({ type: 'lease-stolen', board: BOARD, from: 'user:bob', by: 'user:carol', reason: '紧急修复' })
    await service.unlockTarget(BOARD, { holder: 'user:carol', token: carol.token })
    expect(service.board(BOARD).lease).toBeNull()

    expect(recorded()).toEqual(['lock user:troy true', 'queue user:bob true', 'unlock user:troy true', 'steal user:carol true', 'unlock user:carol true'])
    // boardd sent the plain holders; only the module knows the lab's form.
    expect(JSON.stringify(await take())).not.toContain('boardlab:')
    expect(errors).not.toHaveBeenCalled()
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
