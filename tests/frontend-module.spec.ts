import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { validateManifest } from '../src/server/modules/marketplace.ts'
import { BoardService } from '../src/server/service.ts'

const manifest = {
  id: 'example-workbench', name: 'Example Workbench', category: 'frontend', version: '1.0.0',
  entry: 'node index.mjs', contracts: [],
  ui: { title: 'Example Workbench', frontend: { version: 1, entry: 'pages/index.html' } },
}

it('validates the frontend protocol version and relative HTML entry', () => {
  expect(validateManifest(manifest, 'fixture').ui?.frontend).toEqual(manifest.ui.frontend)
  for (const frontend of [{ version: 2, entry: 'index.html' }, { version: 1, entry: '../index.html' }, { version: 1, entry: 'index.js' }, null]) {
    expect(() => validateManifest({ ...manifest, ui: { ...manifest.ui, frontend } }, 'fixture')).toThrow(/ui.frontend/)
  }
})

it('selects an enabled workbench while preserving the API and offline fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'frontend-module-'))
  const db = openDatabase(join(root, 'boardd.sqlite'))
  const modulesDir = join(root, 'modules')
  const moduleDir = join(modulesDir, 'frontend', manifest.id)
  const uiDir = join(root, 'default')
  mkdirSync(join(moduleDir, 'ui', 'pages'), { recursive: true })
  mkdirSync(uiDir)
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(moduleDir, 'index.mjs'), 'process.stdin.resume()')
  writeFileSync(join(moduleDir, 'ui', 'pages', 'index.html'), '<h1>Module workbench</h1>')
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({
    id: 'simple-ui', name: 'SimpleUI', ui: { frontend: { version: 1, entry: 'index.html' } },
  }))
  writeFileSync(join(uiDir, 'index.html'), '<h1>Default workbench</h1>')
  const service = new BoardService({
    db, modulesDir,
    ha: { verify: async () => 'ok', call: async () => {}, discover: async () => ({ devices: [], slots: [], unassigned: [] }) },
    mux: { open: async () => { throw new Error('unused') }, gate: async () => {}, online: () => false, stopAll: async () => [], start: async (_adapter, alias) => alias, stop: async () => {} },
    hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' }, scripts: { run: async () => ({ code: 0, output: '', timedOut: false }) } },
  })
  const server = await serve(service, { port: 0, socketPath: join(root, 'socket'), uiDir, frontend: manifest.id })
  const address = server.http[0]!.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
  const get = (path: string) => new Promise<{ status: number | undefined, location: string | undefined, body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: address.port, path, headers: { host: '127.0.0.1:0' } }, response => {
      let body = ''
      response.setEncoding('utf8').on('data', chunk => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode, location: response.headers.location, body }))
      response.on('error', reject)
    })
    req.on('error', reject).end()
  })
  try {
    const catalog = await get('/api/frontends')
    expect(JSON.parse(catalog.body)).toEqual({ frontends: [
      { id: 'simple-ui', name: 'SimpleUI', builtin: true },
      { id: manifest.id, name: manifest.name, builtin: false },
    ] })
    const entry = await get('/')
    expect(entry).toMatchObject({ status: 302, location: './api/modules/example-workbench/ui/pages/index.html' })
    expect(await get(entry.location!.slice(1))).toMatchObject({ status: 200, body: '<h1>Module workbench</h1>' })
    expect(await get('/?frontend=simple-ui')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/?frontend=')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/?frontend=example-workbench')).toMatchObject({ status: 302, location: entry.location })
    expect(await get('/?frontend=unknown')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/api/state')).toMatchObject({ status: 200 })
    service.toggleModule('user:tester', manifest.id, false)
    expect(JSON.parse((await get('/api/frontends')).body).frontends).toEqual([{ id: 'simple-ui', name: 'SimpleUI', builtin: true }])
    expect(await get('/')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
  } finally {
    await server.close()
    service.modulesManager.stopAll()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
