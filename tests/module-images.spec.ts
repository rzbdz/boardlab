import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const MIB = 1024 * 1024
const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')

function setup(): { root: string, dir: string, manager: ModuleManager } {
  const root = mkdtempSync(join(tmpdir(), 'module-images-'))
  roots.push(root)
  const dir = join(root, 'modules', 'image-source')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'default.img'), 'default image')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id: 'image-source', name: 'Image source', category: 'images', version: '0.1.0', entry: `${process.execPath} -e 0`, contracts: [],
    ui: { title: 'Images', files: [{ key: 'image', label: 'Image', defaultPath: 'default.img', maxSizeMb: 1 }] },
  }))
  const db = openDatabase(join(root, 'state.sqlite'))
  const manager = new ModuleManager(join(root, 'modules'), db, new Registry())
  cleanups.push(async () => { await manager.stopAll(); db.close() })
  return { root, dir, manager }
}

describe('module file uploads', () => {
  it('stores an upload under its own name, replaces it with the next one and restores the default', () => {
    const { root, dir, manager } = setup()
    const uploads = join(dir, 'uploads')
    const custom = () => manager.getConfig('image-source').__files as Record<string, string>
    expect(manager.get('image-source')?.files?.[0]).toMatchObject({ isCustom: false, filename: 'default.img', sha256: sha256('default image') })

    const first = manager.uploadFile('image-source', 'image', '../../private.img', Buffer.from('custom image'))
    expect(first).toMatchObject({ isCustom: true, filename: 'private.img', sha256: sha256('custom image') })
    expect(existsSync(join(root, 'private.img'))).toBe(false)
    expect(existsSync(join(root, 'modules', 'private.img'))).toBe(false)
    expect(readdirSync(uploads)).toEqual(['image.img'])

    const second = manager.uploadFile('image-source', 'image', 'next.bin', Buffer.from('second image'))
    expect(second).toMatchObject({ isCustom: true, filename: 'next.bin', sha256: sha256('second image') })
    expect(readdirSync(uploads)).toEqual(['image.bin'])
    expect(custom()).toEqual({ image: join(uploads, 'image.bin') })

    // Uploads of the same size land on the same path and, on a filesystem with coarse timestamps, can share an mtime
    // with the hash cached for the previous one; each must be hashed anew.
    for (let round = 0; round < 20; round++) {
      const content = `round ${String(round).padStart(2, '0')}`
      expect(manager.uploadFile('image-source', 'image', 'next.bin', Buffer.from(content)).sha256).toBe(sha256(content))
    }

    const restored = manager.restoreDefaultFile('image-source', 'image')
    expect(restored).toMatchObject({ isCustom: false, filename: 'default.img', sha256: sha256('default image') })
    expect(readdirSync(uploads)).toEqual([])
    expect(custom()).toEqual({})
    expect(manager.getConfig('image-source').__filesMeta).toEqual({})
  })

  it('accepts a file of exactly the size limit and refuses one byte more or an empty file, keeping the current file', () => {
    const { manager } = setup()
    const atLimit = Buffer.alloc(MIB, 1)
    expect(manager.uploadFile('image-source', 'image', 'limit.img', atLimit)).toMatchObject({ size: MIB, sha256: sha256(atLimit) })
    expect(() => manager.uploadFile('image-source', 'image', 'over.img', Buffer.alloc(MIB + 1, 2))).toThrow(new Error('文件超过大小限制（最大 1 MB）'))
    expect(() => manager.uploadFile('image-source', 'image', 'empty.img', Buffer.alloc(0))).toThrow(new Error('上传的文件不能为空'))
    expect(manager.get('image-source')?.files?.[0]).toMatchObject({ filename: 'limit.img', size: MIB, sha256: sha256(atLimit) })
  })
})
