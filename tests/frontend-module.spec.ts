import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

interface Workbench {
  service: BoardService
  get: (path: string) => Promise<{ status: number | undefined, location: string | undefined, body: string }>
}

/**
 * Starts boardd with the bundled SimpleUI and one frontend module. `layout` writes the module's `ui/` directory
 * (and anything else) into the module directory before boardd starts; by default the entry is a plain file.
 */
async function withWorkbench(
  options: {
    id?: string
    /** The default frontend; null for none. Without it, the module's. */
    frontend?: string | null
    /** The module's manifest instead of the version 1 one. */
    manifest?: Record<string, unknown>
    basePath?: string
    layout?: (moduleDir: string, root: string) => void
  },
  test: (workbench: Workbench) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'frontend-module-'))
  const db = openDatabase(join(root, 'boardd.sqlite'))
  const modulesDir = join(root, 'modules')
  const id = options.id ?? manifest.id
  const moduleDir = join(modulesDir, 'frontend', id)
  const uiDir = join(root, 'default')
  mkdirSync(moduleDir, { recursive: true })
  mkdirSync(uiDir)
  writeFileSync(join(moduleDir, 'manifest.json'), JSON.stringify({ ...options.manifest ?? manifest, id }))
  writeFileSync(join(moduleDir, 'index.mjs'), 'process.stdin.resume()')
  const layout = options.layout ?? (dir => {
    mkdirSync(join(dir, 'ui', 'pages'), { recursive: true })
    writeFileSync(join(dir, 'ui', 'pages', 'index.html'), '<h1>Module workbench</h1>')
  })
  layout(moduleDir, root)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({
    id: 'simple-ui', name: 'SimpleUI', ui: { frontend: { version: 1, entry: 'index.html' } },
  }))
  writeFileSync(join(uiDir, 'index.html'), '<h1>Default workbench</h1>')
  const service = new BoardService({
    db, modulesDir,
    hardware: { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } },
  })
  const frontend = options.frontend === null ? undefined : options.frontend ?? id
  const server = await serve(service, { port: 0, socketPath: join(root, 'socket'), uiDir, frontend, basePath: options.basePath })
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
    await test({ service, get })
  } finally {
    await server.close()
    service.modulesManager.stopAll()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const SIMPLE_UI = { id: 'simple-ui', name: 'SimpleUI', builtin: true, version: 1 }
const catalog = async (workbench: Workbench) => JSON.parse((await workbench.get('/api/frontends')).body).frontends

it('selects an enabled workbench while preserving the API and offline fallback', async () => {
  await withWorkbench({}, async workbench => {
    const { service, get } = workbench
    expect(await catalog(workbench)).toEqual([SIMPLE_UI, { id: manifest.id, name: manifest.name, builtin: false, version: 1 }])
    const entry = await get('/')
    expect(entry).toMatchObject({ status: 302, location: './api/modules/example-workbench/ui/pages/index.html' })
    expect(await get(entry.location!.slice(1))).toMatchObject({ status: 200, body: '<h1>Module workbench</h1>' })
    expect(await get('/?frontend=simple-ui')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/?frontend=')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/?frontend=example-workbench')).toMatchObject({ status: 302, location: entry.location })
    expect(await get('/?frontend=unknown')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await get('/api/state')).toMatchObject({ status: 200 })
    service.toggleModule('user:tester', manifest.id, false)
    expect(await catalog(workbench)).toEqual([SIMPLE_UI])
    expect(await get('/')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
  })
}, 10_000)

it('offers no workbench whose entry leaves the module ui directory through a symlink', async () => {
  const escapes: Array<(moduleDir: string, root: string) => void> = [
    // The entry file links to a file of the module outside ui/.
    moduleDir => {
      mkdirSync(join(moduleDir, 'ui', 'pages'), { recursive: true })
      writeFileSync(join(moduleDir, 'secret.html'), '<h1>Module secret</h1>')
      symlinkSync(join(moduleDir, 'secret.html'), join(moduleDir, 'ui', 'pages', 'index.html'))
    },
    // ui/ itself links to a directory outside the module.
    (moduleDir, root) => {
      mkdirSync(join(root, 'elsewhere', 'pages'), { recursive: true })
      writeFileSync(join(root, 'elsewhere', 'pages', 'index.html'), '<h1>Outside the module</h1>')
      symlinkSync(join(root, 'elsewhere'), join(moduleDir, 'ui'))
    },
  ]
  for (const layout of escapes) {
    await withWorkbench({ layout }, async workbench => {
      expect(await catalog(workbench)).toEqual([SIMPLE_UI])
      expect(await workbench.get('/')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
      expect(await workbench.get('/?frontend=example-workbench')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    })
  }
}, 20_000)

it('keeps the bundled frontend when a module claims its id', async () => {
  await withWorkbench({ id: 'simple-ui' }, async workbench => {
    expect(await catalog(workbench)).toEqual([SIMPLE_UI])
    expect(await workbench.get('/')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    expect(await workbench.get('/?frontend=simple-ui')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
  })
}, 10_000)

const look = {
  ...manifest, id: 'my-look', name: '我的外观', version: '1.2.0',
  ui: { title: '我的外观', frontend: { version: 2, entry: 'dist/frontend.js', styles: ['frontend.css', 'dist/more.css'] } },
}

/** A version 2 module's ui/ directory with every file its manifest names. */
function lookFiles(moduleDir: string) {
  mkdirSync(join(moduleDir, 'ui', 'dist'), { recursive: true })
  writeFileSync(join(moduleDir, 'ui', 'dist', 'frontend.js'), 'export default { components: {} }\n')
  writeFileSync(join(moduleDir, 'ui', 'frontend.css'), ':root { --accent: red; }\n')
  writeFileSync(join(moduleDir, 'ui', 'dist', 'more.css'), '.x { color: red; }\n')
}

const LOOK = {
  id: 'my-look', name: '我的外观', builtin: false, version: 2,
  entry: 'api/modules/my-look/ui/dist/frontend.js?v=1.2.0',
  styles: ['api/modules/my-look/ui/frontend.css?v=1.2.0', 'api/modules/my-look/ui/dist/more.css?v=1.2.0'],
}

it('validates a version 2 frontend: a relative module entry and at most eight relative style sheets', () => {
  const withFrontend = (frontend: unknown) => ({ ...manifest, ui: { ...manifest.ui, frontend } })
  for (const frontend of [
    { version: 2, entry: 'frontend.js' },
    { version: 2, entry: 'dist/frontend.mjs', styles: [] },
    { version: 2, entry: 'frontend.js', styles: ['a.css', 'themes/dark.min.css'] },
    { version: 2, entry: 'frontend.js', styles: Array.from({ length: 8 }, (_, i) => `s${i}.css`) },
  ]) expect(validateManifest(withFrontend(frontend), 'fixture').ui?.frontend).toEqual(frontend)
  for (const frontend of [
    { version: 2, entry: '../frontend.js' },
    { version: 2, entry: '/frontend.js' },
    { version: 2, entry: 'frontend.ts' },
    { version: 2, entry: 'frontend.js', styles: 'a.css' },
    { version: 2, entry: 'frontend.js', styles: ['../a.css'] },
    { version: 2, entry: 'frontend.js', styles: ['a.js'] },
    { version: 2, entry: 'frontend.js', styles: [null] },
    { version: 2, entry: 'frontend.js', styles: Array.from({ length: 9 }, (_, i) => `s${i}.css`) },
    { version: 3, entry: 'frontend.js' },
  ]) expect(() => validateManifest(withFrontend(frontend), 'fixture')).toThrow(/ui.frontend/)
})

it('lists a version 2 frontend with its files and the default, and serves the bundled page for it at the root', async () => {
  await withWorkbench({ id: 'my-look', manifest: look, layout: lookFiles }, async workbench => {
    const listed = JSON.parse((await workbench.get('/api/frontends')).body)
    expect(listed).toEqual({ frontends: [SIMPLE_UI, LOOK], default: 'my-look' })
    for (const path of ['/', '/?frontend=my-look', '/?frontend=my-look&x=1']) {
      expect(await workbench.get(path)).toMatchObject({ status: 200, location: undefined, body: '<h1>Default workbench</h1>' })
    }
    expect(await workbench.get(`/${LOOK.entry}`)).toMatchObject({ status: 200, body: 'export default { components: {} }\n' })
    for (const style of LOOK.styles) expect((await workbench.get(`/${style}`)).status).toBe(200)

    workbench.service.toggleModule('user:tester', 'my-look', false)
    expect(JSON.parse((await workbench.get('/api/frontends')).body)).toEqual({ frontends: [SIMPLE_UI], default: 'my-look' })
    expect(await workbench.get('/')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
  })
}, 10_000)

it('has no default without --frontend', async () => {
  await withWorkbench({ id: 'my-look', manifest: look, layout: lookFiles, frontend: null }, async workbench => {
    expect(JSON.parse((await workbench.get('/api/frontends')).body)).toEqual({ frontends: [SIMPLE_UI, LOOK], default: null })
  })
}, 10_000)

it('offers no version 2 frontend with a file that is missing or leaves the module ui directory', async () => {
  const broken: Array<(moduleDir: string, root: string) => void> = [
    moduleDir => { lookFiles(moduleDir); rmSync(join(moduleDir, 'ui', 'dist', 'more.css')) },
    moduleDir => {
      lookFiles(moduleDir)
      rmSync(join(moduleDir, 'ui', 'dist', 'frontend.js'))
      writeFileSync(join(moduleDir, 'secret.js'), 'export default {}\n')
      symlinkSync(join(moduleDir, 'secret.js'), join(moduleDir, 'ui', 'dist', 'frontend.js'))
    },
    (moduleDir, root) => {
      lookFiles(moduleDir)
      rmSync(join(moduleDir, 'ui', 'frontend.css'))
      writeFileSync(join(root, 'outside.css'), '.x {}\n')
      symlinkSync(join(root, 'outside.css'), join(moduleDir, 'ui', 'frontend.css'))
    },
  ]
  for (const layout of broken) {
    await withWorkbench({ id: 'my-look', manifest: look, layout }, async workbench => {
      expect(JSON.parse((await workbench.get('/api/frontends')).body)).toEqual({ frontends: [SIMPLE_UI], default: 'my-look' })
      expect(await workbench.get('/?frontend=my-look')).toMatchObject({ status: 200, body: '<h1>Default workbench</h1>' })
    })
  }
}, 20_000)

it('gives version 2 addresses relative to the workbench root below a base path', async () => {
  await withWorkbench({ id: 'my-look', manifest: look, layout: lookFiles, basePath: '/lab' }, async workbench => {
    expect(JSON.parse((await workbench.get('/lab/api/frontends')).body)).toEqual({ frontends: [SIMPLE_UI, LOOK], default: 'my-look' })
    expect(await workbench.get('/lab/?frontend=my-look')).toMatchObject({ status: 200, location: undefined, body: '<h1>Default workbench</h1>' })
    expect(await workbench.get(`/lab/${LOOK.entry}`)).toMatchObject({ status: 200, body: 'export default { components: {} }\n' })
    expect((await workbench.get(`/${LOOK.entry}`)).status).toBe(404)
  })
}, 10_000)
