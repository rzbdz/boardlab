import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { listModuleFirmware, resolveModuleFirmware } from '../src/server/modules/firmware.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function moduleAt(root: string, id: string, soc: string, purpose: string, content: string): string {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${purpose}.bin`)
  writeFileSync(file, content)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id, name: id, category: 'firmware', version: '0.1.0', entry: 'node -e 0', contracts: ['lab.firmware@1'],
    ui: { title: id, files: [{ key: purpose, soc, label: purpose, defaultPath: `${purpose}.bin` }] },
  }))
  return file
}

describe('firmware and scan module targets', () => {
  it('filters firmware by SoC, rejects ambiguity, and recalculates changed-content hashes', () => {
    const root = mkdtempSync(join(tmpdir(), 'firmware-scan-'))
    roots.push(root)
    moduleAt(join(root, 'modules'), 'firmware-k3', 'k3', 'fsbl', 'k3 fsbl')
    const k1 = moduleAt(join(root, 'modules'), 'firmware-k1', 'k1', 'fsbl', 'k1 fsbl')
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(join(root, 'modules'), db, new Registry())
    try {
      const all = listModuleFirmware(manager)
      expect(all.map(item => `${item.soc}/${item.purpose}`).sort()).toEqual(['k1/fsbl', 'k3/fsbl'])
      expect(resolveModuleFirmware(manager, 'fsbl', 'k3', () => { throw new Error('not found') }).soc).toBe('k3')
      expect(() => resolveModuleFirmware(manager, 'fsbl', null, () => { throw new Error('ambiguous') })).toThrow(/ambiguous/)
      writeFileSync(k1, 'tampered')
      const resolved = resolveModuleFirmware(manager, 'fsbl', 'k1', () => { throw new Error('not found') })
      expect(resolved.sha256).toBe(createHash('sha256').update(readFileSync(k1)).digest('hex'))
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
