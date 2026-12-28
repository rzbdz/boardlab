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

describe('human/chat module target', () => {
  it('publishes generic navigation and MCP metadata without agent-host coupling', async () => {
    const root = mkdtempSync(join(tmpdir(), 'human-chat-'))
    roots.push(root)
    const dir = join(root, 'chat')
    mkdirSync(join(dir, 'ui'), { recursive: true })
    writeFileSync(join(dir, 'ui', 'index.html'), '<!doctype html><html><body>chat</body></html>')
    writeFileSync(join(dir, 'index.mjs'), `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'action/ping') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }) + '\\n')
})
`)
    const manifest: ModuleManifest = {
      id: 'chat', name: 'Chat', category: 'people', version: '0.1.0', entry: 'node index.mjs', contracts: [],
      mcp: { tools: [{ name: 'send_message', description: 'Send a human message', readOnlyHint: false }] },
      ui: {
        title: 'Chat', navTabs: [{ key: 'chat', label: '对话', entry: 'ui/index.html', order: 30 }],
        fields: [{ key: 'token', label: 'Token', type: 'password' }], actions: [{ id: 'ping', label: 'Ping' }],
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(root, db, new Registry(), { managedRoot: join(root, 'managed'), stateDir: root })
    try {
      const info = manager.get('chat')
      expect(info?.manifest.ui?.navTabs?.[0]?.entry).toBe('ui/index.html')
      expect(manager.listActiveMcpTools().map(tool => tool.fullName)).toContain('mod_chat_send_message')
      expect(info).not.toHaveProperty('config')
      expect(await manager.runAction('chat', 'ping')).toEqual({ ok: true })
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
