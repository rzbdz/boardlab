import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDatabase } from '../src/server/db.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'
import { Registry } from '../src/kernel/registry.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('module registry publish fixture', () => {
  it('publishes a reproducible archive and installs it from an offline file source', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-publish-'))
    roots.push(root)
    const source = join(root, 'source')
    const packageRoot = join(root, 'package')
    mkdirSync(source, { recursive: true })
    mkdirSync(packageRoot, { recursive: true })
    writeFileSync(join(packageRoot, 'manifest.json'), JSON.stringify({
      id: 'fixture-publish', name: '发布 fixture', category: 'tools', version: '1.2.3',
      entry: 'node index.mjs', contracts: ['lab.target@1'],
    }) + '\n')
    writeFileSync(join(packageRoot, 'index.mjs'), [
      "import { createInterface } from 'node:readline';",
      "createInterface({ input: process.stdin }).on('line', line => { const msg = JSON.parse(line); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n'); });",
      '',
    ].join('\n'))

    const packageA = join(root, 'fixture-publish-a.tgz')
    const packageB = join(root, 'fixture-publish-b.tgz')
    const tarArgs = ['-czf', packageA, '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-C', packageRoot, '.']
    execFileSync('tar', tarArgs)
    execFileSync('tar', ['-czf', packageB, ...tarArgs.slice(2)])
    const archive = readFileSync(packageA)
    const sha256 = createHash('sha256').update(archive).digest('hex')
    expect(readFileSync(packageB).equals(archive)).toBe(true)

    const registryPath = join(source, 'registry.json')
    writeFileSync(registryPath, JSON.stringify({
      schemaVersion: 1,
      modules: [{
        id: 'fixture-publish', name: '发布 fixture', category: 'tools', contracts: ['lab.target@1'],
        versions: [{ version: '1.2.3', downloadUrl: pathToFileURL(packageA).toString(), sha256 }],
      }],
    }, null, 2) + '\n')

    const db = openDatabase(join(root, 'market.sqlite'))
    const managed = join(root, 'managed')
    const manager = new ModuleManager('', db, new Registry(), { managedRoot: managed })
    const market = manager.marketplace!
    try {
      market.saveSource({ id: 'offline-fixture', name: '离线 fixture', url: pathToFileURL(registryPath).toString() })
      const synced = await market.syncSource('offline-fixture')
      expect(synced.moduleCount).toBe(1)
      const offer = market.listCachedMarket([]).find(item => item.id === 'fixture-publish')
      expect(offer?.latestVersion).toBe('1.2.3')
      expect(offer?.sources[0]?.versions[0]?.sha256).toBe(sha256)
      const staged = await market.stageFromSource('fixture-publish', 'offline-fixture')
      expect(staged.manifest.id).toBe('fixture-publish')
      expect(staged.version).toBe('1.2.3')
      expect(staged.sha256).toBe(sha256)
      expect(readFileSync(join(staged.extractedRoot, 'manifest.json'), 'utf8')).toContain('fixture-publish')
      rmSync(staged.stageDir, { recursive: true, force: true })

      const installed = await manager.installFromSource('fixture-publish', 'offline-fixture')
      expect(installed.manifest.id).toBe('fixture-publish')
      expect(installed.installKind).toBe('registry')
      expect(installed.installedVersion).toBe('1.2.3')
      expect(JSON.parse(readFileSync(join(managed, 'installed', 'fixture-publish', '.install.json'), 'utf8'))).toMatchObject({
        sourceId: 'offline-fixture', version: '1.2.3', installKind: 'registry', sha256,
      })

      const badRegistry = join(source, 'bad-registry.json')
      writeFileSync(badRegistry, JSON.stringify({
        schemaVersion: 1,
        modules: [{ id: 'fixture-publish', name: '发布 fixture', category: 'tools', contracts: ['lab.target@1'], versions: [{
          version: '1.2.3', downloadUrl: pathToFileURL(packageA).toString(), sha256: '0'.repeat(64),
        }] }],
      }))
      market.saveSource({ id: 'bad-fixture', name: '错误 fixture', url: pathToFileURL(badRegistry).toString() })
      await market.syncSource('bad-fixture')
      await expect(market.stageFromSource('fixture-publish', 'bad-fixture')).rejects.toThrow(/SHA-256/) 
    } finally {
      manager.stopAll()
      db.close()
    }
  })
})
