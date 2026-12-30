import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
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
  db.prepare(`INSERT INTO settings(key, value) VALUES('ha.url', 'http://ha.test:8123'), ('ha.token', 'secret-token-value')`).run()
  svc.confirmSlots('user:troy', [0, 1].map(slot => ({ slot, resetEntity: `switch.ctrl_001_board_${slot}_reset`, fastbootEntity: `button.ctrl_001_board_${slot}_fastboot_mode` })))
  svc.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })
  return svc
}

/** A uiDir with the Modern bundle's manifest, so serve() treats the HTTP API as the Modern frontend's. */
function modernUiDir() {
  const uiDir = join(dir, 'modern', 'ui')
  mkdirSync(uiDir, { recursive: true })
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>Modern</title>')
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
      expect(state).toMatchObject({ yields: [], attention: [], restored: null, markets: [], loadProblems: [] })
      expect(state.labs).toEqual([])
      // Module page parts the mainline does not hold answer with empty shapes.
      expect(state.alerts).toEqual({ recent: [] })
      expect(state.human).toEqual({ open: 0, items: [] })
      expect(state.clients).toMatchObject({ machines: [] })
      expect(state['nexus-images'].autocache).toMatchObject({ enabled: false, schedule: { time: '08:00', timezone: 'Asia/Shanghai' } })
      const ids = state.modules.map((mod: { id: string }) => mod.id)
      expect(ids).toEqual(expect.arrayContaining(['modern', 'system', 'clients', 'nexus-images', 'boardctrl']))
      expect(state.modules.every((mod: { id: string, title: string }) => mod.id && mod.title)).toBe(true)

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

  it('answers the Modern contract endpoints and page catalog', async () => {
    const { running, json } = await withServer(true)
    try {
      expect(await json('/api/frontends')).toEqual({ default: 'modern', current: 'modern', frontends: [{ name: 'modern', title: 'Modern' }] })
      const catalog = await json('/api/module-markets')
      expect(catalog.pages.map((page: { id: string }) => page.id)).toEqual([
        'spacemit-dc-ca', 'nexus-images', 'human', 'chat', 'feedback', 'alerts', 'console-watch', 'nyaterm', 'market',
        'terminal', 'clients', 'boardctrl', 'boardtoolset', 'jtag-debugger',
      ])
      expect(catalog.pages.every((page: { ui: string }) => page.ui.startsWith('module-ui/') && page.ui.endsWith('/ui.js'))).toBe(true)
      const version = await json('/api/system/version')
      expect(version).toMatchObject({ handover: { stable: expect.any(Boolean) } })
      const logs = await json('/api/logs?board=com260')
      expect(logs).toMatchObject({ source: 'backend', base: 0, matched: logs.lines.length })
      expect(await json('/api/logs?board=com260&meta=1')).toMatchObject({ source: 'backend', total: logs.lines.length })
      expect(await json('/api/openapi.json')).toMatchObject({ openapi: '3.1.0' })
    } finally { await running.close() }
  })

  it('sends console input under the lock and accepts optional-capability writes', async () => {
    const { bench, svc, running, json, post } = await withServer(true)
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
      expect(await (await post('/api/confirm', { target: 'com260' })).json()).toEqual({ ok: true })
      expect(await (await post('/api/feedback', { subject: 'x' })).json()).toMatchObject({ ok: true })
      expect((await post('/api/no-such-endpoint', {})).status).toBe(404)
      expect((await fetch(`${running.http[0]!.address() && `http://127.0.0.1:${(running.http[0]!.address() as { port: number }).port}`}/api/board?name=missing`)).status).toBe(404)
    } finally { await running.close() }
  })

  it('keeps mainline shapes when the simple page is served', async () => {
    const { running, json } = await withServer(false)
    try {
      const state = await json('/api/state', { headers: { 'X-Boards-User': 'alice' } })
      expect(state.you).toBe('user:alice')
      expect(state).toHaveProperty('slots')
      expect(state).toHaveProperty('updates')
      expect(state).not.toHaveProperty('modules')
      expect(await json('/api/frontends')).toEqual({ frontends: [] })
      // Writes outside the Modern contract stay 404.
      const unknown = await fetch(`${running.http[0]!.address() && `http://127.0.0.1:${(running.http[0]!.address() as { port: number }).port}`}/api/feedback`, { method: 'POST', body: '{}' })
      expect(unknown.status).toBe(404)
    } finally { await running.close() }
  })
})
