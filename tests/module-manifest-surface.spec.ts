import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

const SECRET = 'hook-5d2e81b0-secret-marker'

// Answers every action with exactly what it received, so a test can see what reached the module.
const ECHO_MODULE = `
import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (typeof message.method === 'string' && message.method.startsWith('action/') && message.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { method: message.method, params: message.params } }) + '\\n')
  }
})
`

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('module manifest surface', () => {
  it('passes action params to the module, returns its result unchanged and lists MCP tools only while enabled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-surface-'))
    roots.push(root)
    const dir = join(root, 'modules', 'alert-hub')
    mkdirSync(join(dir, 'ui'), { recursive: true })
    writeFileSync(join(dir, 'ui', 'index.html'), '<!doctype html><html><body>alerts</body></html>')
    writeFileSync(join(dir, 'index.mjs'), ECHO_MODULE)
    const manifest: ModuleManifest = {
      id: 'alert-hub', name: 'Alerts', category: 'alerts', version: '0.1.0', entry: `${process.execPath} index.mjs`, contracts: [],
      mcp: { tools: [{ name: 'send-test', description: 'Send a test notification', readOnlyHint: false }] },
      ui: {
        title: 'Alerts', navTabs: [{ key: 'alerts', label: '告警', entry: 'ui/index.html', order: 30 }],
        fields: [{ key: 'url', label: 'URL', type: 'string' }, { key: 'webhook', label: 'Webhook', type: 'password' }],
        actions: [{ id: 'test', label: 'Test channel' }],
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(join(root, 'modules'), db, new Registry())
    cleanups.push(async () => { await manager.stopAll(); db.close() })

    manager.saveConfig('alert-hub', { url: 'https://example.invalid/hook', webhook: SECRET })
    expect(manager.get('alert-hub')?.manifest).toEqual(manifest)
    expect(JSON.stringify(manager.get('alert-hub'))).not.toContain(SECRET)
    expect(JSON.stringify(manager.list())).not.toContain(SECRET)

    const params = { channel: '值班群', retries: 3, tags: ['a', null, { nested: true }], note: null }
    expect(await manager.runAction('alert-hub', 'test', params)).toEqual({ method: 'action/test', params })

    expect(manager.listActiveMcpTools().map(tool => tool.fullName)).toEqual(['mod_alert_hub_send_test'])
    manager.toggle('alert-hub', false)
    expect(manager.listActiveMcpTools()).toEqual([])
    await expect(manager.runAction('alert-hub', 'test', params)).rejects.toThrow('模块 alert-hub 未启用')
  }, 20_000)
})

// Records each start and each action it receives; `action/publish` publishes the runtime action `runtime`.
const GATE_MODULE = `
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
appendFileSync('starts', process.pid + '\\n')
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (typeof message.method !== 'string' || !message.method.startsWith('action/') || message.id === undefined) return
  appendFileSync('received', message.method + '\\n')
  if (message.method === 'action/publish') send({ method: '$/uiActions', params: { actions: [{ id: 'runtime', label: 'Runtime' }] } })
  send({ id: message.id, result: { pid: process.pid } })
})
`

function writeGateModule(modulesRoot: string): string {
  const dir = join(modulesRoot, 'gate')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), GATE_MODULE)
  const manifest: ModuleManifest = {
    id: 'gate', name: 'Gate', category: 'misc', version: '0.1.0', entry: `${process.execPath} index.mjs`, contracts: [],
    ui: { title: 'Gate', actions: [{ id: 'test', label: 'Test' }, { id: 'publish', label: 'Publish' }] },
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}

const lines = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []

describe('module actions', () => {
  it('forwards only the actions a module declares in its manifest or published, without starting it for another id', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-actions-'))
    roots.push(root)
    const dir = writeGateModule(join(root, 'modules'))
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(join(root, 'modules'), db, new Registry())
    cleanups.push(async () => { await manager.stopAll(); db.close() })

    const { pid } = await manager.runAction('gate', 'test') as { pid: number }
    process.kill(pid, 'SIGKILL')
    await expect.poll(() => manager.get('gate')!.running, { timeout: 5000 }).toBe(false)
    await expect(manager.runAction('gate', 'runtime')).rejects.toThrow('模块 gate 未声明操作：runtime')
    expect(manager.get('gate')).toMatchObject({ running: false, pid: null })
    expect(lines(join(dir, 'starts'))).toEqual([String(pid)])

    // A published action is accepted next to the manifest's, until the module is reloaded.
    await manager.runAction('gate', 'publish')
    await manager.runAction('gate', 'runtime')
    await manager.runAction('gate', 'test')
    await expect(manager.runAction('gate', 'other')).rejects.toThrow('模块 gate 未声明操作：other')
    expect(() => manager.assertAction('gate', '')).toThrow('模块 gate 未声明操作：')
    manager.reload('gate')
    await expect(manager.runAction('gate', 'runtime')).rejects.toThrow('模块 gate 未声明操作：runtime')
    await expect(manager.runAction('missing', 'test')).rejects.toThrow('没有找到模块：missing')
    expect(lines(join(dir, 'received'))).toEqual(['action/test', 'action/publish', 'action/runtime', 'action/test'])
  }, 20_000)

  it('answers an undeclared action over HTTP with a bad request and keeps it out of the history', async () => {
    const { BoardService } = await import('../src/server/service.ts')
    const { serve } = await import('../src/server/http.ts')
    const { BoardsClient, BoardsApiError } = await import('../src/shared/client.ts')
    const root = mkdtempSync(join(tmpdir(), 'module-actions-http-'))
    roots.push(root)
    const dir = writeGateModule(join(root, 'modules'))
    const db = openDatabase(join(root, 'boardd.sqlite'))
    const hardware = { usb: () => [], serialAdapters: () => [], fastboot: { run: async () => '' } }
    const service = new BoardService({ db, modulesDir: join(root, 'modules'), hardware })
    const socket = join(root, 'boardd.sock')
    const server = await serve(service, { port: 0, socketPath: socket, uiDir: null })
    cleanups.push(async () => { await server.close(); await service.modulesManager.stopAll(); db.close() })
    const client = new BoardsClient(socket, 'user:troy')

    const refused = await client.runModuleAction('gate', 'undeclared').catch(error => error)
    expect(refused).toBeInstanceOf(BoardsApiError)
    expect(refused).toMatchObject({ status: 400, code: 'invalid', message: '模块 gate 未声明操作：undeclared' })
    await expect(service.runModuleAction('user:troy', 'gate', 'undeclared')).rejects.toMatchObject({ code: 'invalid' })
    await expect(client.runModuleAction('nope', 'test')).rejects.toMatchObject({ status: 404 })
    expect(await client.runModuleAction('gate', 'test')).toMatchObject({ pid: expect.any(Number) })

    const history = JSON.stringify(await client.call('GET', '/api/history?limit=1000'))
    expect(history).toContain('gate:test')
    expect(history).not.toContain('undeclared')
    expect(lines(join(dir, 'received'))).toEqual(['action/test'])
  }, 20_000)
})
