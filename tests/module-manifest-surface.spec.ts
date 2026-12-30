import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
