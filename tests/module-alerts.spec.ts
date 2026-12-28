import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('generic alert and feedback module target', () => {
  it('keeps webhook fields module-owned and exposes only declared actions/tools', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-alerts-'))
    roots.push(root)
    const dir = join(root, 'alerts')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.mjs'), `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'action/test') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }) + '\\n')
})
`)
    const manifest: ModuleManifest = {
      id: 'alerts', name: 'Alerts', category: 'alerts', version: '0.1.0', entry: 'node index.mjs', contracts: [],
      mcp: { tools: [{ name: 'test_channel', description: 'Test a notification channel', readOnlyHint: false }] },
      ui: { title: 'Alerts', fields: [{ key: 'webhook', label: 'Webhook', type: 'password' }], actions: [{ id: 'test', label: 'Test channel' }] },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(root, db, new Registry(), { managedRoot: join(root, 'managed'), stateDir: root })
    try {
      const info = manager.get('alerts')
      expect(info?.manifest.ui?.fields?.[0]?.type).toBe('password')
      expect(info?.manifest.mcp?.tools?.[0]?.name).toBe('test_channel')
      expect(info).not.toHaveProperty('config')
      expect(await manager.runAction('alerts', 'test')).toEqual({ ok: true })
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
