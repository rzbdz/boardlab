import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('image source module files', () => {
  it('bounds filenames, records checksum metadata, and restores defaults', () => {
    const root = mkdtempSync(join(tmpdir(), 'module-images-'))
    roots.push(root)
    const dir = join(root, 'image-source')
    mkdirSync(dir, { recursive: true })
    const defaultFile = join(dir, 'default.img')
    writeFileSync(defaultFile, 'default image')
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      id: 'image-source', name: 'Image source', category: 'images', version: '0.1.0', entry: 'node -e 0', contracts: [],
      ui: { title: 'Images', fields: [{ key: 'url', label: 'URL', type: 'string' }, { key: 'password', label: 'Password', type: 'password' }], files: [{ key: 'image', label: 'Image', defaultPath: 'default.img', maxSizeMb: 1 }] },
    }))
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(root, db, new Registry(), { managedRoot: join(root, 'managed'), stateDir: root })
    try {
      const before = manager.get('image-source')?.files?.[0]
      expect(before?.sha256).toBe(createHash('sha256').update('default image').digest('hex'))
      const uploaded = manager.uploadFile('image-source', 'image', '../../private.img', Buffer.from('custom image'))
      expect(uploaded.filename).toBe('private.img')
      expect(uploaded.sha256).toBe(createHash('sha256').update('custom image').digest('hex'))
      expect(existsSync(join(root, 'private.img'))).toBe(false)
      expect(existsSync(join(dir, 'uploads', 'image.img'))).toBe(true)
      expect(() => manager.uploadFile('image-source', 'image', 'oversized.img', Buffer.alloc(2 * 1024 * 1024))).toThrow(/大小|size|限制/i)
      const restored = manager.restoreDefaultFile('image-source', 'image')
      expect(restored.isCustom).toBe(false)
      expect(restored.sha256).toBe(before?.sha256)
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
