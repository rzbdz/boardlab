/**
 * Lease tokens boardd keeps for a person's lease on an external board, for a module that declares `lease-tokens`
 * (`src/server/modules/lease-tokens.ts`): only for people, only while it is the same lease, kept across restarts,
 * never shown anywhere, and nothing at all for a module that does not opt in. The module is
 * `fakes/external-board-module.mjs`, which checks tokens like a real lab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { serve } from '../src/server/http.ts'
import { LeaseTokenStore } from '../src/server/modules/lease-tokens.ts'
import type { BoardService } from '../src/server/service.ts'
import { socketPathFor } from '../src/shared/client.ts'
import type { Board, BoardEvent, Lease } from '../src/shared/types.ts'
import { BOARD, MODULE, post, startLab, waitFor, type LabOptions } from './helpers/external-lab.ts'
import { freePort } from './helpers/ports.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const start = (options: LabOptions = {}) => startLab(cleanups, options)

/** Every operation that needs the lease, as `holder` without a token, and the module route each one calls. */
const OPERATIONS = ['/boards/reset', '/boards/fastboot', '/boards/fastboot/command', '/boards/flash', '/boards/send', '/boards/stage', '/boards/boot']
async function everyOperation(service: BoardService, root: string, caller: { holder: string, token?: string | null }) {
  const image = join(root, 'Image.itb')
  writeFileSync(image, 'kernel')
  const results: string[] = []
  for (const call of [
    () => service.reset(BOARD, caller),
    () => service.fastboot(BOARD, caller),
    () => service.fastbootCommand(BOARD, caller, { action: 'getvar', arg: 'product' }),
    () => service.flash(BOARD, caller, { partition: 'boot', file: image }),
    () => service.send(BOARD, caller, { text: 'ls' }),
    () => service.stage(BOARD, caller, { firmware: 'fsbl' }),
    () => service.boot(BOARD, caller, { files: [image] }),
  ]) {
    results.push(await call().then(() => 'done', (error: Error) => error.message))
  }
  return results
}

const sent = (calls: Array<{ path: string, holder: string | null, token: string | null }>) =>
  calls.map(call => `${call.path.split('?')[0]} ${call.holder} ${call.token}`).sort()
const expected = (holder: string, token: string | null) => OPERATIONS.map(path => `${path} ${holder} ${token}`).sort()

function rows(db: DatabaseSync): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM module_lease_tokens').get() as { n: number }).n)
}

function events(service: BoardService): BoardEvent[] {
  const seen: BoardEvent[] = []
  const listener = (event: BoardEvent) => seen.push(event)
  service.events.on('event', listener)
  cleanups.push(() => { service.events.off('event', listener) })
  return seen
}

describe('lease tokens of an external board with lease-tokens', () => {
  it('adds the kept token for the person holding the lease on every operation, and drops it at unlock', async () => {
    const { service, take, root } = await start({ leaseTokens: true })
    expect((await service.lock(BOARD, 'user:troy', '调内核')).token).toBe('token-1')
    await take()

    const troy = { holder: 'user:troy' }
    expect(await everyOperation(service, root, troy)).toEqual(OPERATIONS.map(() => 'done'))
    expect(sent(await take())).toEqual(expected('user:troy', 'token-1'))

    // Another person and agents, even troy's own, get nothing: an agent always presents its own token.
    for (const holder of ['user:bob', 'agent:troy:codex/s1', 'agent:bob:codex/s2']) {
      await expect(service.reset(BOARD, { holder })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
      expect(await take()).toEqual([post('/boards/reset', holder, { holder, token: null })])
    }
    // A token the caller brings is sent as it is, once, even when it is wrong.
    await expect(service.reset(BOARD, { holder: 'user:troy', token: 'wrong' })).rejects.toMatchObject({ code: 'locked', message: '锁令牌不对' })
    expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: 'wrong' })])

    await service.unlockTarget(BOARD, troy)
    expect(await take()).toEqual([post('/boards/unlock', 'user:troy', { holder: 'user:troy', token: 'token-1' })])
    await waitFor(() => service.board(BOARD).lease === null, 'the lease to end')
    expect(await everyOperation(service, root, troy)).toEqual(OPERATIONS.map(() => '锁令牌不对'))
    expect(sent(await take())).toEqual(expected('user:troy', null))
  }, 30_000)

  it('keeps nothing for an agent, which must present the token from its own lock call', async () => {
    const { service, take, db } = await start({ leaseTokens: true })
    const agent = 'agent:troy:codex/s1'
    const { token } = await service.lock(BOARD, agent, '跑测试')
    await take()
    expect(rows(db)).toBe(0)
    for (const holder of [agent, 'agent:troy:codex/s2', 'user:troy']) {
      await expect(service.reset(BOARD, { holder })).rejects.toMatchObject({ code: 'locked' })
      expect(await take()).toEqual([post('/boards/reset', holder, { holder, token: null })])
    }
    await service.reset(BOARD, { holder: agent, token })
    expect(await take()).toEqual([post('/boards/reset', agent, { holder: agent, token })])
  }, 20_000)

  it('drops a person\'s token when an agent or another person gets the board through boardd', async () => {
    const { service, take, db } = await start({ leaseTokens: true })
    const first = await service.lock(BOARD, 'user:troy', '调内核')
    expect(rows(db)).toBe(1)
    await service.unlockTarget(BOARD, { holder: 'user:troy', token: first.token })
    expect(rows(db)).toBe(0)

    await service.lock(BOARD, 'user:troy', '调内核')
    const stolen = await service.stealTarget(BOARD, 'user:carol', '紧急修复')
    expect(stolen.token).toBe('token-3')
    await take()
    await expect(service.reset(BOARD, { holder: 'user:troy' })).rejects.toMatchObject({ code: 'locked' })
    await service.reset(BOARD, { holder: 'user:carol' })
    expect(await take()).toEqual([
      post('/boards/reset', 'user:troy', { holder: 'user:troy', token: null }),
      post('/boards/reset', 'user:carol', { holder: 'user:carol', token: 'token-3' }),
    ])

    await service.unlockTarget(BOARD, { holder: 'user:carol' })
    await service.lock(BOARD, 'agent:troy:codex/s1', '跑测试')
    expect(rows(db)).toBe(0)
  }, 20_000)

  it('keeps the token when boardd restarts on the same state directory, and when the module is disabled for a while', async () => {
    const first = await start({ leaseTokens: true })
    await first.service.lock(BOARD, 'user:troy', '调内核')
    await first.stop()

    const again = await start({ leaseTokens: true, root: first.root })
    await waitFor(() => again.service.board(BOARD).lease?.holder === 'user:troy', 'the lab to report the lease')
    await again.service.reset(BOARD, { holder: 'user:troy' })
    expect(await again.take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: 'token-1' })])

    again.service.toggleModule('user:troy', MODULE, false)
    expect(again.service.boards().some(board => board.name === BOARD)).toBe(false)
    expect(rows(again.db)).toBe(1)
    again.service.toggleModule('user:troy', MODULE, true)
    await waitFor(() => again.service.boards().some(board => board.name === BOARD && board.lease?.holder === 'user:troy'), 'the board to come back')
    await again.take()
    await again.service.unlockTarget(BOARD, { holder: 'user:troy' })
    expect(await again.take()).toEqual([post('/boards/unlock', 'user:troy', { holder: 'user:troy', token: 'token-1' })])
    expect(again.service.board(BOARD).lease).toBeNull()
    expect(rows(again.db)).toBe(0)
  }, 30_000)

  it('drops the token when the lab reports the board free, held by somebody else, or under a new lease', async () => {
    for (const change of [null, 'user:bob', 'user:troy']) {
      const { service, take, lab, db } = await start({ leaseTokens: true })
      await service.lock(BOARD, 'user:troy', '调内核')
      await lab(change)
      await waitFor(() => rows(db) === 0, 'the kept token to go')
      await take()
      // Even when the lab gave troy a new lease directly, the old token is not sent for it.
      await expect(service.reset(BOARD, { holder: 'user:troy' })).rejects.toMatchObject({ code: 'locked' })
      expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: null })])
    }
  }, 40_000)

  it('keeps the token a person gets from the queue, from lease-granted or from waiting, and never passes it on', async () => {
    const { service, take, db } = await start({ leaseTokens: true })
    const seen = events(service)
    const carol = await service.lock(BOARD, 'user:carol', '调内核')
    expect(await service.lock(BOARD, 'user:troy', '排队', { queue: 'join' })).toMatchObject({ token: null, queued: { position: 1 } })
    await service.unlockTarget(BOARD, { holder: 'user:carol', token: carol.token })
    await waitFor(() => seen.some(event => event.type === 'lease-granted'), 'troy to be promoted')
    expect(seen.find(event => event.type === 'lease-granted')).toEqual({ type: 'lease-granted', board: BOARD, holder: 'user:troy' })
    await take()
    await service.reset(BOARD, { holder: 'user:troy' })
    expect(await take()).toEqual([post('/boards/reset', 'user:troy', { holder: 'user:troy', token: 'token-2' })])

    // An agent promoted from the queue gets nothing kept; troy's token goes with troy's lease.
    await service.lock(BOARD, 'agent:troy:codex/s1', '排队', { queue: 'join' })
    await service.unlockTarget(BOARD, { holder: 'user:troy' })
    await waitFor(() => service.board(BOARD).lease?.holder === 'agent:troy:codex/s1', 'the agent to be promoted')
    expect(rows(db)).toBe(0)

    // `queue: 'wait'` answers with the lease when it comes, and boardd keeps that token too.
    const waiting = service.lock(BOARD, 'user:bob', '等着', { queue: 'wait' })
    await waitFor(() => service.board(BOARD).waiters.some(waiter => waiter.holder === 'user:bob'), 'bob to wait')
    await service.unlockTarget(BOARD, { holder: 'agent:troy:codex/s1', token: 'token-3' })
    expect((await waiting).token).toBe('token-4')
    await take()
    await service.reset(BOARD, { holder: 'user:bob' })
    expect(await take()).toEqual([post('/boards/reset', 'user:bob', { holder: 'user:bob', token: 'token-4' })])
  }, 30_000)

  it('drops the kept tokens with the module when it is uninstalled', async () => {
    const { service, db } = await start({ leaseTokens: true })
    await service.lock(BOARD, 'user:troy', '调内核')
    expect(rows(db)).toBe(1)
    service.uninstallModule('user:troy', MODULE)
    expect(rows(db)).toBe(0)
  }, 20_000)
})

describe('lease tokens of an external board without lease-tokens', () => {
  it('keeps and adds nothing, also when lease-granted carries a token', async () => {
    const { service, take, root, db } = await start()
    await service.lock(BOARD, 'user:troy', '调内核')
    expect(rows(db)).toBe(0)
    await take()
    await everyOperation(service, root, { holder: 'user:troy' })
    expect(sent(await take())).toEqual(expected('user:troy', null))

    await service.lock(BOARD, 'user:bob', '排队', { queue: 'join' })
    await service.unlockTarget(BOARD, { holder: 'user:troy', token: 'token-1' })
    await waitFor(() => service.board(BOARD).lease?.holder === 'user:bob', 'bob to be promoted')
    expect(rows(db)).toBe(0)
    await take()
    await expect(service.reset(BOARD, { holder: 'user:bob' })).rejects.toMatchObject({ code: 'locked' })
    expect(await take()).toEqual([post('/boards/reset', 'user:bob', { holder: 'user:bob', token: null })])
  }, 30_000)
})

describe('a kept token never leaves boardd', () => {
  it('is not in the state, the board, the history, events or logs', async () => {
    const logged: string[] = []
    for (const method of ['log', 'error', 'warn', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(' ')) })
    }
    const { service, root } = await start({ leaseTokens: true })
    const seen = events(service)
    await service.lock(BOARD, 'user:carol', '调内核')
    await service.lock(BOARD, 'user:troy', '排队', { queue: 'join' })
    await service.unlockTarget(BOARD, { holder: 'user:carol' })
    await waitFor(() => seen.some(event => event.type === 'lease-granted'), 'troy to be promoted')
    await service.reset(BOARD, { holder: 'user:troy' })
    await expect(service.reset(BOARD, { holder: 'user:bob' })).rejects.toMatchObject({ code: 'locked' })

    const server = await serve(service, { port: await freePort(), socketPath: socketPathFor(root), uiDir: null })
    cleanups.push(() => server.close())
    const bodies = await Promise.all(['/api/state', `/api/board?name=${BOARD}`, '/api/history'].map(path => unix(root, 'GET', path, 'user:troy')))
    const everything = JSON.stringify({ bodies, seen, logged, state: service.state('user:troy'), history: service.history() })
    expect(everything).toContain('user:troy')
    expect(everything).not.toMatch(/token-\d/)
  }, 30_000)
})

/** One request on the Unix socket, as `holder`. */
function unix(root: string, method: 'GET' | 'POST', path: string, holder: string, body?: unknown): Promise<{ status: number, body: any }> {
  return http({ socketPath: socketPathFor(root), headers: { 'x-boards-holder': holder } }, method, path, body)
}

function http(target: { socketPath?: string, port?: number, headers: Record<string, string> }, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number, body: any }> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request({
      ...target.socketPath ? { socketPath: target.socketPath } : { host: '127.0.0.1', port: target.port },
      method,
      path,
      headers: {
        ...target.headers,
        ...target.port ? { Host: `127.0.0.1:${target.port}` } : {},
        ...payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {},
      },
    }, response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { text += chunk })
      response.on('end', () => {
        let parsed: unknown = text
        try { parsed = JSON.parse(text) } catch {}
        resolve({ status: response.statusCode ?? 0, body: parsed })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}

describe('who may act without a token, on a local and an external board alike', () => {
  it('lets the same callers act through the page and the Unix socket on both', async () => {
    const { service, root } = await start({ leaseTokens: true })
    service.addBoard('user:troy', { name: 'local-1' })
    const port = await freePort()
    const server = await serve(service, { port, socketPath: socketPathFor(root), uiDir: null })
    cleanups.push(() => server.close())
    const page = (name: string) => ({ port, headers: { 'x-boards-user': name } })
    const socket = (holder: string) => ({ socketPath: socketPathFor(root), headers: { 'x-boards-holder': holder } })

    /** Whether `who` may reset `board`: anything but 423 got past the lease check (the local board has no slot to reset). */
    const outcomes = async (board: string, lockAs: ReturnType<typeof page>, tries: Array<[string, ReturnType<typeof page> | ReturnType<typeof socket>, string?]>) => {
      const locked = await http(lockAs, 'POST', '/api/lock', { board, purpose: '测试' })
      expect(locked.status).toBe(200)
      const out: string[] = []
      for (const [label, who, token] of tries) {
        const res = await http(who, 'POST', '/api/reset', { board, ...token ? { token } : {} })
        out.push(`${label}: ${res.status === 423 ? 'refused' : 'allowed'}`)
      }
      const freed = await http(lockAs, 'POST', '/api/unlock', { board, token: locked.body.token })
      expect(freed.status).toBe(200)
      return { out, token: locked.body.token as string }
    }
    const personTries: Array<[string, ReturnType<typeof page> | ReturnType<typeof socket>]> = [
      ['page as troy', page('troy')],
      ['page as bob', page('bob')],
      ['socket as user:troy', socket('user:troy')],
      ['socket as troy\'s agent', socket('agent:troy:codex/s1')],
      ['socket as another agent', socket('agent:bob:codex/s2')],
    ]
    const local = await outcomes('local-1', page('troy'), personTries)
    const external = await outcomes(BOARD, page('troy'), personTries)
    expect(external.out).toEqual(local.out)
    expect(local.out).toEqual([
      'page as troy: allowed', 'page as bob: refused', 'socket as user:troy: allowed', 'socket as troy\'s agent: refused', 'socket as another agent: refused',
    ])

    // An agent's lease: naming that agent without its token is refused everywhere, also for its owner.
    const agent = socket('agent:troy:codex/a')
    const agentTries = (token?: string): Array<[string, ReturnType<typeof page> | ReturnType<typeof socket>, string?]> => [
      ['another agent naming it', socket('agent:troy:codex/a')],
      ['its owner on the page', page('troy')],
      ['with its token', agent, token],
    ]
    const localOut: string[] = []
    const externalOut: string[] = []
    for (const [board, out] of [['local-1', localOut], [BOARD, externalOut]] as const) {
      const locked = await http(agent, 'POST', '/api/lock', { board, purpose: '测试' })
      for (const [label, who, token] of agentTries(locked.body.token)) {
        const res = await http(who, 'POST', '/api/reset', { board, ...token ? { token } : {} })
        out.push(`${label}: ${res.status === 423 ? 'refused' : 'allowed'}`)
      }
      await http(agent, 'POST', '/api/unlock', { board, token: locked.body.token })
    }
    expect(externalOut).toEqual(localOut)
    expect(localOut).toEqual(['another agent naming it: refused', 'its owner on the page: refused', 'with its token: allowed'])
  }, 30_000)
})

describe('ModuleLeaseTokens', () => {
  const lease = (holder: string, id = 'lease-1'): Lease => ({ id, board: BOARD, holder, purpose: '', startedAt: '', status: 'held', endedAt: null, endReason: null })
  const listed = (value: Lease | null) => [{ name: BOARD, lease: value } as Board]
  const setup = () => {
    const db = new DatabaseSync(':memory:')
    cleanups.push(() => db.close())
    return new LeaseTokenStore(db).forModule('m')
  }
  const troy = { holder: 'user:troy' }

  it('does not let a board list from a sync begun before the lock drop its token', () => {
    const tokens = setup()
    // Sync 1 began, then troy's lock returned, then sync 1 answered with the board still free.
    tokens.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 1)
    tokens.observe(listed(null), 1)
    expect(tokens.caller(BOARD, troy, lease('user:troy'))).toEqual({ ...troy, token: 't1' })
    // Sync 2 began after the lock: its list is current.
    tokens.observe(listed(null), 2)
    expect(tokens.caller(BOARD, troy, lease('user:troy'))).toEqual(troy)
  })

  it('keeps the token while the board is not listed, and matches the lease id only when both are known', () => {
    const tokens = setup()
    tokens.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 0)
    tokens.observe([], 1)
    expect(tokens.caller(BOARD, troy, lease('user:troy'))).toEqual({ ...troy, token: 't1' })
    expect(tokens.caller(BOARD, troy, lease('user:troy', ''))).toEqual({ ...troy, token: 't1' })
    expect(tokens.caller(BOARD, troy, lease('user:troy', 'lease-2'))).toEqual(troy)
    expect(tokens.caller(BOARD, troy, null)).toEqual(troy)
  })

  it('keeps the token when a lock again answers the same lease without a token, and drops it otherwise', () => {
    for (const token of [null, undefined]) {
      const tokens = setup()
      tokens.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 0)
      tokens.granted(BOARD, 'user:troy', lease('user:troy'), token, 0)
      expect(tokens.caller(BOARD, troy, lease('user:troy'))).toEqual({ ...troy, token: 't1' })
    }
    const other = setup()
    other.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 0)
    other.granted(BOARD, 'user:troy', lease('user:troy', 'lease-2'), null, 0)
    expect(other.caller(BOARD, troy, lease('user:troy', 'lease-2'))).toEqual(troy)
    expect(other.caller(BOARD, troy, lease('user:troy'))).toEqual(troy)
    const bob = setup()
    bob.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 0)
    bob.granted(BOARD, 'user:bob', lease('user:bob'), null, 0)
    expect(bob.caller(BOARD, troy, lease('user:troy'))).toEqual(troy)
  })

  it('drops a person\'s token on a lock by anybody else, and ignores a promotion that is not the listed lease', () => {
    const tokens = setup()
    tokens.granted(BOARD, 'user:troy', lease('user:troy'), 't1', 0)
    tokens.granted(BOARD, 'agent:troy:codex/s1', lease('agent:troy:codex/s1', 'lease-2'), 't2', 0)
    expect(tokens.caller(BOARD, troy, lease('user:troy'))).toEqual(troy)
    tokens.promoted(BOARD, 'user:troy', 't3', lease('user:bob', 'lease-3'), 0)
    expect(tokens.caller(BOARD, troy, lease('user:troy', 'lease-3'))).toEqual(troy)
    tokens.promoted(BOARD, 'user:troy', 't3', lease('user:troy', 'lease-3'), 0)
    expect(tokens.caller(BOARD, troy, lease('user:troy', 'lease-3'))).toEqual({ ...troy, token: 't3' })
  })
})
