import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { modernLogsFrom, modernLogMeta } from '../src/server/modern-compat.ts'
import { Bench } from './fakes/bench.ts'

let dir: string
let services: BoardService[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'modern-bff-')); services = [] })
afterEach(() => {
  for (const s of services) s.modulesManager.stopAll()
  rmSync(dir, { recursive: true, force: true })
})

function service(bench = new Bench([])) {
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const svc = new BoardService(bench.options(db, { modulesDir: join(dir, 'modules') }))
  services.push(svc)
  svc.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })
  return svc
}

/** A uiDir with the Modern bundle's manifest, so serve() treats the HTTP API as the Modern frontend's. */
function modernUiDir() {
  const uiDir = join(dir, 'modern', 'ui')
  mkdirSync(uiDir, { recursive: true })
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>Modern</title>')
  mkdirSync(join(uiDir, 'views'), { recursive: true })
  writeFileSync(join(uiDir, 'views', 'modules.js'), 'export const ui = { module: "modern", views() { return [] } }')
  writeFileSync(join(dir, 'modern', 'manifest.json'), JSON.stringify({
    id: 'modern', name: 'Modern', category: 'frontend', contracts: [], ui: { title: 'Modern', frontend: { version: 1, entry: 'index.html' } },
  }))
  return uiDir
}

async function withServer(modern: boolean) {
  const bench = new Bench([])
  const svc = service(bench)
  const running = await serve(svc, { port: 38000 + Math.floor(Math.random() * 1000), socketPath: join(dir, 'socket'), uiDir: modern ? modernUiDir() : null })
  const address = running.http[0]!.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
  const base = `http://127.0.0.1:${address.port}`
  const json = async (path: string, init?: RequestInit) => (await fetch(base + path, init)).json()
  const post = (path: string, body: unknown, user?: string) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(user ? { 'X-Boards-User': user } : {}) }, body: JSON.stringify(body),
  })
  return { bench, svc, running, base, json, post }
}

describe('Modern BFF', () => {
  it('reshapes state, board and history for the Modern frontend', async () => {
    const { svc, running, json, post } = await withServer(true)
    try {
      await post('/api/lock', { board: 'com260', purpose: '测试' })
      await post('/api/unlock', { board: 'com260' })

      const state = await json('/api/state', { headers: { 'X-Boards-User': 'alice' } })
      expect(state.you).toBe('user:alice')
      expect(state.boards).toHaveLength(1)
      expect(state.boards[0]).toMatchObject({
        name: 'com260', slot: 1, slotRef: 'slot:1', slotLabel: '1', backend: 'local', lab: null, busy: null, stepping: null,
      })
      // Fields better-boardlab's own boardd sends but mainline has no data for are not invented.
      for (const key of ['yields', 'attention', 'restored', 'markets', 'labs', 'firmware']) expect(state).not.toHaveProperty(key)
      // Only boardd's modules and the frontend's own view parts are listed; no uninstalled module has a state part.
      const expected = [...new Set(['modern', 'system', ...svc.modules().map(mod => mod.manifest.id)])].sort()
      expect(state.modules.map((mod: { id: string }) => mod.id).sort()).toEqual(expected)
      expect(state.modules.every((mod: { id: string, title: string }) => mod.id && mod.title)).toBe(true)
      for (const key of ['alerts', 'human', 'feedback', 'chat', 'clients', 'console-watch', 'boardtoolset', 'nexus-images', 'plugins']) {
        expect(state).not.toHaveProperty(key)
      }

      const detail = await json('/api/board?name=com260')
      expect(detail.board).toMatchObject({ name: 'com260', backend: 'local', slotRef: 'slot:1' })
      expect(detail.actions[0]).toMatchObject({ kind: 'unlock', title: '放锁' })
      expect(detail.actions.some((action: { kind: string, title: string }) => action.kind === 'lock' && action.title === '拿锁')).toBe(true)
      expect(detail.leases).toHaveLength(1)

      const history = await json('/api/history')
      expect(history.actions[0]).toMatchObject({ kind: 'unlock', title: '放锁' })
      expect(history.leases).toHaveLength(1)
      expect(history).not.toHaveProperty('scans')
    } finally { await running.close() }
  })

  it('serves the frontend own page part and only the capabilities boardd has', async () => {
    const { running, json, base, post } = await withServer(true)
    try {
      expect(await json('/api/frontends')).toEqual({ default: 'modern', current: 'modern', frontends: [{ name: 'modern', title: 'Modern' }] })
      // The page part is the Modern frontend's own module page; no uninstalled module brings a page part.
      expect(await json('/api/module-markets')).toEqual({ markets: [], pages: [{ id: 'modern', ui: 'views/modules.js' }], problems: [] })
      const version = await json('/api/system/version')
      expect(version).toMatchObject({ handover: { stable: expect.any(Boolean) } })
      const logs = await json('/api/logs?board=com260')
      expect(logs).toMatchObject({ source: 'backend', base: 0, matched: logs.lines.length })
      expect(await json('/api/logs?board=com260&meta=1')).toMatchObject({ source: 'backend', total: logs.lines.length })
      const index = await json('/api')
      expect(index.described).toEqual(expect.arrayContaining([{ method: 'GET', path: '/api/state', about: '', module: 'boardd' }]))
      // A frontend asks the index before a call an older boardd would answer 404 to.
      expect(index.endpoints).toEqual(expect.arrayContaining(['GET /api/logs', 'GET /api/module-markets', 'POST /api/cancel']))
      expect(index.endpoints).not.toContain('GET /api/boots')
      expect(await json('/api/openapi.json')).toMatchObject({ openapi: '3.1.0', paths: { '/api/state': { get: expect.any(Object) } } })
      for (const path of ['/api/alerts', '/api/human/requests', '/api/console-watch', '/api/chat/sessions', '/api/ca', '/api/files/usage', '/api/market', '/api/markets', '/api/jtag/debuggers', '/api/nexus-images/autocache/cache', '/api/boardctrl/site', '/api/labs/kinds', '/api/labs/slots', '/api/boot/methods', '/api/boot/options', '/api/flash/tools', '/api/relay', '/api/serial/config?board=com260', '/api/boots', '/api/boot-marks']) {
        expect((await fetch(base + path)).status, path).toBe(404)
      }
      expect((await post('/api/market/install', {})).status).toBe(404)
      const page = await fetch(`${base}/views/modules.js`)
      expect(page.status).toBe(200)
      expect(page.headers.get('content-type')).toContain('javascript')
    } finally { await running.close() }
  })

  it('sends console input under the lock and rejects writes boardd does not have', async () => {
    const { bench, svc, running, post, base } = await withServer(true)
    try {
      const refused = await post('/api/console/input', { board: 'com260', die: 'die0', data: 'x' }, 'alice')
      expect(refused.status).toBe(423)
      await post('/api/lock', { board: 'com260', purpose: '输入' }, 'alice')
      const ok = await post('/api/console/input', { board: 'com260', die: 'die0', data: 'x' }, 'alice')
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ ok: true })
      expect(bench.sent.some(item => item.alias === 'com260' && item.data === 'x')).toBe(true)
      // Typing on the console stays out of the history, as the page's interactive input is not a recorded command.
      expect(svc.detail('com260').actions.some(action => action.kind === 'send')).toBe(false)
      // Optional capabilities mainline does not have are absent, not fake successes.
      for (const path of ['/api/confirm', '/api/yields', '/api/take-over', '/api/feedback', '/api/alerts/channels', '/api/human/resolve', '/api/market/reload', '/api/frontends', '/api/no-such-endpoint']) {
        expect((await post(path, {})).status, path).toBe(404)
      }
      // Cancel only stops a run that is actually running.
      const cancel = await post('/api/cancel', { target: 'com260' })
      expect(cancel.status).toBe(404)
      expect((await fetch(`${base}/api/board?name=missing`)).status).toBe(404)
    } finally { await running.close() }
  })

  it('reads log windows the way the Modern log page asks, with hits and stamped ranges over the lines boardd has', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`)
    // The page reads a 5000-line chunk with `at=line:<start>&before=0&after=4999`: the centre is counted in `after`.
    const chunk = modernLogsFrom(lines, new URLSearchParams('at=line:0&before=0&after=4999')) as { lines: string[], numbers: number[], moreAfter: boolean, snapped: boolean, at: string }
    expect(chunk.lines).toHaveLength(5000)
    expect(chunk.lines[4999]).toBe('line 4999')
    expect(chunk.numbers[0]).toBe(0)
    expect(chunk.numbers[4999]).toBe(4999)
    expect(chunk).toMatchObject({ moreAfter: false, snapped: false, at: 'line:0' })

    const window = modernLogsFrom(lines, new URLSearchParams('at=line:10&before=2&after=3')) as { lines: string[], numbers: number[], moreBefore: boolean, moreAfter: boolean }
    expect(window.lines).toEqual(['line 8', 'line 9', 'line 10', 'line 11', 'line 12', 'line 13'])
    expect(window.numbers).toEqual([8, 9, 10, 11, 12, 13])
    expect(window).toMatchObject({ moreBefore: true, moreAfter: true })

    expect((modernLogsFrom(lines, new URLSearchParams('at=line:9999&before=0&after=1')) as { snapped: boolean, lines: string[] })).toMatchObject({ snapped: true, lines: ['line 4999'] })
    expect((modernLogsFrom(lines, new URLSearchParams('at=start&before=0&after=3')) as { lines: string[] }).lines).toEqual(['line 0', 'line 1', 'line 2'])
    expect((modernLogsFrom(lines, new URLSearchParams('at=end')) as { lines: string[] }).lines).toHaveLength(60)
    expect(modernLogsFrom(lines, new URLSearchParams('meta=1'))).toEqual({ source: 'backend', base: 0, total: 5000, origin: 'buffer:0', stamp: null })
    expect(modernLogMeta([])).toEqual({ source: 'backend', base: 0, total: 0, origin: null, stamp: null })

    const hits = modernLogsFrom(lines, new URLSearchParams('hits=1&grep=line 499')) as { hits: number[], matched: number, hitsTruncated: boolean }
    expect(hits.hits).toEqual([499, ...Array.from({ length: 10 }, (_, i) => 4990 + i)])
    expect(hits).toMatchObject({ matched: 11, hitsTruncated: false })
    expect(modernLogsFrom(lines, new URLSearchParams('hits=1&grep=line 49&regex=1&maxHits=2'))).toMatchObject({ hits: [49, 490], matched: 111, hitsTruncated: true })
    expect(() => modernLogsFrom(lines, new URLSearchParams('hits=1&grep=(&regex=1'))).toThrowError(/不是合法的正则/)

    const stamped = ['[2026-01-01 10:00:00] a', '[2026-01-01 10:00:01] b', '[2026-01-01 10:00:02] c', '[2026-01-01 10:00:03] d']
    expect(modernLogsFrom(stamped, new URLSearchParams('bounds=1&since=2026-01-01 10:00:01&until=2026-01-01 10:00:02'))).toMatchObject({ base: 1, total: 2 })
    expect(modernLogsFrom(stamped, new URLSearchParams('hits=1&grep=a|d&regex=1&since=2026-01-01 10:00:01'))).toMatchObject({ base: 1, total: 3, hits: [3], matched: 1 })
  })

  it('carries module requests and their requester to the Modern page and names them in the history', async () => {
    const { svc, running, json, base, post } = await withServer(true)
    try {
      // A request whose requester is still calling the module: the module names the holder its open call came from.
      const request = svc.modulesManager.requests.store.create('human-requests', { prompt: 'Press reset', choices: ['done', 'cannot'], requester: 'agent:alice:claude/s1' })
      const pending = await json('/api/modules/requests', { headers: { 'X-Boards-User': 'alice' } })
      expect(pending.requests).toEqual([expect.objectContaining({ id: request.id, moduleId: 'human-requests', prompt: 'Press reset', requester: 'agent:alice:claude/s1', status: 'pending' })])
      // The index lists the routes the page asks before it reads them.
      const index = await json('/api')
      expect(index.endpoints).toEqual(expect.arrayContaining(['GET /api/modules/requests', 'POST /api/modules/requests/answer', 'POST /api/modules/requests/cancel']))
      // The page's route answers as the person on the page.
      const answered = await post('/api/modules/requests/answer', { id: request.id, answer: 'done' }, 'alice')
      expect(answered.status).toBe(200)
      expect(await answered.json()).toMatchObject({ status: 'answered', answer: 'done', answeredBy: 'user:alice', requester: 'agent:alice:claude/s1' })
      expect(await json('/api/modules/requests', { headers: { 'X-Boards-User': 'alice' } })).toEqual({ requests: [] })
      // The history row says what happened and who asked, in mainline's own title.
      const history = await json('/api/history')
      expect(history.actions[0]).toMatchObject({ kind: 'module-request-answer', title: '回答模块请求', message: '已回答：done（请求方：agent:alice:claude/s1）' })
      const second = svc.modulesManager.requests.store.create('human-requests', { prompt: 'Again' })
      const cancelled = await post('/api/modules/requests/cancel', { id: second.id }, 'alice')
      expect(cancelled.status).toBe(200)
      expect((await json('/api/history')).actions[0]).toMatchObject({ kind: 'module-request-cancel', title: '取消模块请求', message: '已取消模块请求' })
      expect((await fetch(`${base}/api/modules/requests`, { headers: { 'X-Boards-User': 'alice' } })).status).toBe(200)
    } finally { await running.close() }
  })

  it('keeps mainline shapes when the simple page is served', async () => {
    const { running, json, base } = await withServer(false)
    try {
      const state = await json('/api/state', { headers: { 'X-Boards-User': 'alice' } })
      expect(state.you).toBe('user:alice')
      expect(state).toHaveProperty('slots')
      expect(state).toHaveProperty('updates')
      expect(state).not.toHaveProperty('modules')
      expect(await json('/api/frontends')).toEqual({ frontends: [], default: null })
      // Writes outside the Modern contract stay 404.
      expect((await fetch(`${base}/api/feedback`, { method: 'POST', body: '{}' })).status).toBe(404)
    } finally { await running.close() }
  })
})
