import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDatabase } from '../src/server/db.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { Registry } from '../src/kernel/registry.ts'

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const MODULE_ID = 'fixture-publish'

/** The files of one version of the package: a manifest, a nested text file and a binary with every byte value. */
function packageFiles(version: string): Record<string, Buffer> {
  return {
    'manifest.json': Buffer.from(JSON.stringify({
      id: MODULE_ID, name: '发布 fixture', category: 'tools', version, entry: `${process.execPath} -e 0`, contracts: [],
    }) + '\n'),
    'lib/version.txt': Buffer.from(`版本 ${version}\n`),
    'data/all-bytes.bin': Buffer.from([...Array(256).keys(), version.length]),
  }
}

/** Packs the files with plain `tar -czf` (no GNU-only flags) and returns the archive path and its sha256. */
function pack(root: string, version: string): { file: string, sha256: string } {
  const dir = join(root, `package-${version}`)
  for (const [name, content] of Object.entries(packageFiles(version))) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  const file = join(root, `${MODULE_ID}-${version}.tgz`)
  execFileSync('tar', ['-czf', file, '-C', dir, '.'])
  return { file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }
}

function filesUnder(dir: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    out[relative(dir, path)] = readFileSync(path)
  }
  return out
}

function writeRegistry(file: string, versions: Array<{ version: string, file: string, sha256: string }>): string {
  writeFileSync(file, JSON.stringify({
    schemaVersion: 1,
    modules: [{
      id: MODULE_ID, name: '发布 fixture', category: 'tools', contracts: [],
      versions: versions.map(v => ({ version: v.version, downloadUrl: pathToFileURL(v.file).toString(), sha256: v.sha256 })),
    }],
  }))
  return pathToFileURL(file).toString()
}

describe('module install from a registry source', () => {
  it('installs the highest version with every file of its package and refuses a package whose sha256 differs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-publish-'))
    roots.push(root)
    // 1.10.0 sorts below 1.2.3 as text, so only a semantic version comparison picks it.
    const older = { version: '1.2.3', ...pack(root, '1.2.3') }
    const newer = { version: '1.10.0', ...pack(root, '1.10.0') }

    const db = openDatabase(join(root, 'market.sqlite'))
    const managed = join(root, 'managed')
    const manager = new ModuleManager('', db, new Registry(), { managedRoot: managed })
    cleanups.push(async () => { await manager.stopAll(); db.close() })
    const market = manager.marketplace!

    market.saveSource({ id: 'offline', name: '离线源', url: writeRegistry(join(root, 'registry.json'), [older, newer]) })
    expect((await market.syncSource('offline')).moduleCount).toBe(1)
    const offer = market.listCachedMarket([]).find(item => item.id === MODULE_ID)
    expect(offer?.latestVersion).toBe('1.10.0')

    const installed = await manager.installFromSource(MODULE_ID, 'offline')
    expect(installed).toMatchObject({ installKind: 'registry', installedVersion: '1.10.0', sha256: newer.sha256 })
    const installDir = join(managed, 'installed', MODULE_ID)
    const { '.install.json': record, ...files } = filesUnder(installDir)
    expect(JSON.parse(record!.toString())).toMatchObject({ sourceId: 'offline', version: '1.10.0', installKind: 'registry', sha256: newer.sha256 })
    expect(files).toEqual(packageFiles('1.10.0'))

    market.saveSource({ id: 'tampered', name: '错误源', url: writeRegistry(join(root, 'tampered.json'), [{ ...older, sha256: newer.sha256 }]) })
    await market.syncSource('tampered')
    await expect(manager.installFromSource(MODULE_ID, 'tampered', '1.2.3')).rejects.toThrow(
      `模块包 SHA-256 校验失败（期望 ${newer.sha256.slice(0, 12)}…，实际 ${older.sha256.slice(0, 12)}…）`,
    )
    expect(manager.get(MODULE_ID)?.installedVersion).toBe('1.10.0')
    expect(filesUnder(installDir)['lib/version.txt']?.toString()).toBe('版本 1.10.0\n')
  }, 20_000)
})
