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
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'frontend-selection-')); services = [] })
afterEach(() => {
  for (const service of services) service.modulesManager.stopAll()
  rmSync(dir, { recursive: true, force: true })
})

/** A bundled page directory with the minimal index.html and manifest boardd reads. */
function bundled(root: string, id: string, name: string, body: string) {
  const base = join(root, id)
  const uiDir = join(base, 'ui')
  mkdirSync(uiDir, { recursive: true })
  writeFileSync(join(uiDir, 'index.html'), `<h1>${body}</h1>`)
  writeFileSync(join(base, 'manifest.json'), JSON.stringify({
    id, name, category: 'frontend', contracts: [], ui: { title: name, frontend: { version: 1, entry: 'index.html' } },
  }))
  return uiDir
}

/** The duplicated old module: a version 1 page titled Modern, like the leftover modern-workbench on sw1. */
function duplicateModern(root: string) {
  const moduleDir = join(root, 'modules', 'modern-workbench')
  mkdirSync(join(moduleDir, 'ui'), { recursive: true })
  writeFileSync(join(moduleDir, 'ui', 'index.html'), '<h1>Old module</h1>')
  writeFileSync(join(moduleDir, 'index.js'), 'process.stdin.resume()')
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
    id: 'modern-workbench', name: 'Modern', category: 'frontend', version: '0.1.0', entry: 'node index.js', contracts: [],
    ui: { title: 'Modern', frontend: { version: 1, entry: 'index.html' } },
  }))
  return join(root, 'modules')
}

async function start(options: { dbPath: string, modernDir: string, simpleDir: string, frontend?: string, modulesDir?: string }) {
  const db = openDatabase(options.dbPath)
  const bench = new Bench([])
  const svc = new BoardService(bench.options(db, { modulesDir: options.modulesDir ?? join(dir, 'modules') }))
  services.push(svc)
  const running = await serve(svc, {
    port: 38000 + Math.floor(Math.random() * 1000), socketPath: join(dir, `socket-${services.length}`), uiDir: options.simpleDir, frontend: options.frontend ?? 'modern',
    builtins: [{ id: 'simple-ui', name: 'SimpleUI', uiDir: options.simpleDir }, { id: 'modern', name: 'Modern', uiDir: options.modernDir }],
  })
  const address = running.http[0]!.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
  const base = `http://127.0.0.1:${address.port}`
  const get = async (path: string) => {
    const response = await fetch(base + path, { redirect: 'manual' })
    return { status: response.status, location: response.headers.get('location'), text: await response.text() }
  }
  const json = async (path: string) => JSON.parse((await get(path)).text)
  const post = (path: string, body: unknown = {}) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { svc, running, base, get, json, post }
}

describe('frontend choice in settings', () => {
  it('lists SimpleUI and Modern once, dropping a same-titled module, and switches to SimpleUI for good', async () => {
    const modernDir = bundled(dir, 'modern', 'Modern', 'Modern page')
    const simpleDir = bundled(dir, 'simple-ui', 'SimpleUI', 'Simple page')
    const modulesDir = duplicateModern(dir)
    const dbPath = join(dir, 'boards.sqlite')
    const first = await start({ dbPath, modernDir, simpleDir, modulesDir })
    try {
      expect(await first.json('/api/frontends')).toEqual({
        default: 'modern', current: 'modern',
        frontends: [{ name: 'simple-ui', title: 'SimpleUI' }, { name: 'modern', title: 'Modern' }],
      })
      // The Modern page is served at the root and speaks the Modern API shape.
      expect(await first.get('/')).toMatchObject({ status: 200, text: '<h1>Modern page</h1>' })
      expect(await first.json('/api/state')).not.toHaveProperty('slots')

      const chosen = await first.post('/api/frontends?name=simple-ui')
      expect(chosen.status).toBe(200)
      // SimpleUI reads the mainline shape; its settings mark the bundled choice and still offer Modern.
      expect(await first.json('/api/frontends')).toEqual({
        default: 'simple-ui',
        frontends: [
          { id: 'simple-ui', name: 'SimpleUI', builtin: true, version: 1 },
          { id: 'modern', name: 'Modern', builtin: true, version: 1 },
        ],
      })
      expect(await first.get('/')).toMatchObject({ status: 200, text: '<h1>Simple page</h1>' })
      expect(await first.json('/api/state')).toHaveProperty('slots')
      expect((await first.post('/api/frontends?name=missing')).status).toBe(400)

      // A restart with the same `--frontend modern` keeps the saved choice.
      await first.running.close()
      const second = await start({ dbPath, modernDir, simpleDir, modulesDir })
      expect(await second.json('/api/frontends')).toMatchObject({ default: 'simple-ui' })
      expect(await second.get('/')).toMatchObject({ status: 200, text: '<h1>Simple page</h1>' })
      // Switching back to Modern works from the same endpoint.
      expect((await second.post('/api/frontends?name=modern')).status).toBe(200)
      expect(await second.json('/api/frontends')).toEqual({
        default: 'modern', current: 'modern',
        frontends: [{ name: 'simple-ui', title: 'SimpleUI' }, { name: 'modern', title: 'Modern' }],
      })
      expect(await second.get('/')).toMatchObject({ status: 200, text: '<h1>Modern page</h1>' })
      expect(await second.json('/api/state')).not.toHaveProperty('slots')
      await second.running.close()
    } finally {
      // The afterEach hook stops providers and removes the directory.
    }
  })

  it('returns to SimpleUI when the chosen module frontend is disabled or uninstalled', async () => {
    const modernDir = bundled(dir, 'modern', 'Modern', 'Modern page')
    const simpleDir = bundled(dir, 'simple-ui', 'SimpleUI', 'Simple page')
    // A version 1 module the person can select and later disable.
    const moduleDir = join(dir, 'modules', 'example-workbench')
    mkdirSync(join(moduleDir, 'ui'), { recursive: true })
    writeFileSync(join(moduleDir, 'ui', 'index.html'), '<h1>Example module</h1>')
    writeFileSync(join(moduleDir, 'index.js'), 'process.stdin.resume()')
    writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({
      id: 'example-workbench', name: 'Example Workbench', category: 'frontend', version: '1.0.0', entry: 'node index.js', contracts: [],
      ui: { title: 'Example Workbench', frontend: { version: 1, entry: 'index.html' } },
    }))
    // Start with the module as `--frontend` and select it in settings.
    const second = await start({ dbPath: join(dir, 'boards.sqlite'), modernDir, simpleDir, frontend: 'example-workbench', modulesDir: join(dir, 'modules') })
    expect((await second.post('/api/frontends?name=example-workbench')).status).toBe(200)
    expect(await second.get('/')).toMatchObject({ status: 302, location: './api/modules/example-workbench/ui/index.html' })
    second.svc.toggleModule('user:tester', 'example-workbench', false)
    expect((await second.json('/api/frontends')).frontends.map((item: { id: string }) => item.id)).toEqual(['simple-ui', 'modern'])
    expect(await second.get('/')).toMatchObject({ status: 200, text: '<h1>Simple page</h1>' })
    expect(await second.json('/api/state')).toHaveProperty('slots')
    await second.running.close()
  })
})
