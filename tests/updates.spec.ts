import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { parseRemoteSemverTags, type CurrentBuildInfo, type UpdateCheckResult, type UpdateDriver } from '../src/server/updates.ts'
import { BoardsClient } from '../src/shared/client.ts'
import { compareSemver } from '../src/shared/semver.ts'
import type { ModuleManifest, RegistryDocument, UpdateChannel, UpgradeResult } from '../src/shared/types.ts'
import { Bench } from './fakes/bench.ts'

const cleanupDirs: string[] = []
afterEach(() => {
  while (cleanupDirs.length) {
    const dir = cleanupDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix = 'updates-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

function packTar(root: string, manifest: ModuleManifest): { downloadUrl: string, sha256: string } {
  const srcDir = join(root, `src-${manifest.id}-${manifest.version}`)
  mkdirSync(srcDir, { recursive: true })
  writeFileSync(join(srcDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(srcDir, 'index.mjs'), `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`)
  const archivePath = join(root, `${manifest.id}-${manifest.version}.tar.gz`)
  execFileSync('tar', ['-czf', archivePath, '-C', srcDir, '.'])
  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
  return { downloadUrl: pathToFileURL(archivePath).href, sha256 }
}

function makeFakeDriver() {
  const state = {
    currentVersion: '0.1.0',
    currentCommit: 'aaaa111',
    currentTag: null as string | null,
    remoteTags: [] as Array<{ tag: string, commit: string }>,
    mainCommits: [{ sha: 'aaaa111', summary: 'base commit' }],
    upgradeCalls: 0,
  }

  const driver: UpdateDriver = {
    current(): CurrentBuildInfo {
      return {
        version: state.currentVersion,
        commit: state.currentCommit,
        shortCommit: state.currentCommit,
        tag: state.currentTag,
      }
    },
    async check(channel: UpdateChannel): Promise<UpdateCheckResult> {
      if (channel === 'stable') {
        if (!state.remoteTags.length) {
          return {
            channel,
            currentVersion: state.currentVersion,
            currentCommit: state.currentCommit,
            currentTag: state.currentTag,
            latestVersion: null,
            latestCommit: null,
            latestSummary: null,
            behindCount: null,
            status: 'no-tags',
            updateAvailable: false,
            error: null,
          }
        }
        const latest = [...state.remoteTags].sort((a, b) => compareSemver(b.tag, a.tag))[0]!
        const cmp = state.currentTag ? compareSemver(latest.tag, state.currentTag) : compareSemver(latest.tag, state.currentVersion)
        return {
          channel,
          currentVersion: state.currentVersion,
          currentCommit: state.currentCommit,
          currentTag: state.currentTag,
          latestVersion: latest.tag,
          latestCommit: latest.commit,
          latestSummary: `release ${latest.tag}`,
          behindCount: null,
          status: cmp > 0 ? 'update-available' : 'up-to-date',
          updateAvailable: cmp > 0,
          error: null,
        }
      }
      const idx = state.mainCommits.findIndex(c => c.sha === state.currentCommit)
      const latest = state.mainCommits[state.mainCommits.length - 1]!
      const behindCount = idx >= 0 ? Math.max(0, state.mainCommits.length - 1 - idx) : 1
      return {
        channel,
        currentVersion: state.currentVersion,
        currentCommit: state.currentCommit,
        currentTag: state.currentTag,
        latestVersion: latest.sha,
        latestCommit: latest.sha,
        latestSummary: latest.summary,
        behindCount,
        status: behindCount > 0 ? 'update-available' : 'up-to-date',
        updateAvailable: behindCount > 0,
        error: null,
      }
    },
    async upgrade(channel: UpdateChannel, targetRef?: string | null): Promise<UpgradeResult> {
      state.upgradeCalls += 1
      const fromVersion = state.currentTag ?? `v${state.currentVersion}`
      if (channel === 'stable') {
        const target = (targetRef ? state.remoteTags.find(t => t.tag === targetRef) : null)
          ?? [...state.remoteTags].sort((a, b) => compareSemver(b.tag, a.tag))[0]
        if (!target) throw new Error('no tags')
        state.currentTag = target.tag
        state.currentVersion = target.tag.replace(/^v/, '')
        state.currentCommit = target.commit
        return { ok: true, channel, fromVersion, toVersion: target.tag, restartScheduled: false, message: `upgraded to ${target.tag}` }
      }
      const latest = state.mainCommits[state.mainCommits.length - 1]!
      state.currentCommit = latest.sha
      state.currentTag = null
      return { ok: true, channel, fromVersion, toVersion: latest.sha, restartScheduled: false, message: `upgraded to ${latest.sha}` }
    },
  }

  return { state, driver }
}

describe('semver and git tag helpers', () => {
  it('compares SemVer strings with optional v prefix and prereleases', () => {
    expect(compareSemver('v0.1.10', 'v0.1.2')).toBeGreaterThan(0)
    expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0)
    expect(compareSemver('0.1.0', 'v0.1.0')).toBe(0)
    expect(compareSemver('0.1.0', '0.2.0')).toBeLessThan(0)
  })

  it('parses git ls-remote tags, prefers peeled ^{} commits, ignores non-semver tags, and sorts descending', () => {
    const stdout = [
      '1111111111111111111111111111111111111111\trefs/tags/v0.1.0',
      '2222222222222222222222222222222222222222\trefs/tags/v0.1.0^{}',
      '3333333333333333333333333333333333333333\trefs/tags/nightly-build',
      '4444444444444444444444444444444444444444\trefs/tags/v0.2.0-rc.1',
      '5555555555555555555555555555555555555555\trefs/tags/v0.2.0',
      '6666666666666666666666666666666666666666\trefs/tags/v0.1.10',
    ].join('\n')

    const parsed = parseRemoteSemverTags(stdout)
    expect(parsed.map(t => t.tag)).toEqual(['v0.2.0', 'v0.2.0-rc.1', 'v0.1.10', 'v0.1.0'])
    expect(parsed.find(t => t.tag === 'v0.1.0')?.commit).toBe('2222222222222222222222222222222222222222')
  })
})

describe('BoardLab updates, ignores, channels, and lock-gated upgrade', () => {
  it('handles no-tags, stable/preview channels, per-module & bulk ignore, and 409 lock guard', async () => {
    const root = makeTempDir()
    const db = openDatabase(join(root, 'boards.sqlite'))
    const bench = new Bench([])
    const fake = makeFakeDriver()

    const modA100: ModuleManifest = {
      id: 'tools-alpha',
      name: 'Alpha 工具',
      category: 'tools',
      version: '1.0.0',
      entry: 'node index.mjs',
      contracts: ['lab.telemetry@1'],
    }
    const modB100: ModuleManifest = {
      id: 'tools-beta',
      name: 'Beta 工具',
      category: 'tools',
      version: '1.0.0',
      entry: 'node index.mjs',
      contracts: ['lab.telemetry@1'],
    }

    const a100 = packTar(root, modA100)
    const b100 = packTar(root, modB100)
    const registryPath = join(root, 'registry.json')
    const writeRegistry = (doc: RegistryDocument) => writeFileSync(registryPath, JSON.stringify(doc, null, 2))
    const baseRegistry: RegistryDocument = {
      schemaVersion: 1,
      name: 'Test Hub',
      updatedAt: new Date().toISOString(),
      modules: [
        {
          id: modA100.id,
          name: modA100.name,
          category: 'tools',
          description: 'Alpha',
          contracts: ['lab.telemetry@1'],
          versions: [{ version: '1.0.0', ...a100 }],
        },
        {
          id: modB100.id,
          name: modB100.name,
          category: 'tools',
          description: 'Beta',
          contracts: ['lab.telemetry@1'],
          versions: [{ version: '1.0.0', ...b100 }],
        },
      ],
    }
    writeRegistry(baseRegistry)

    const emptyRegistryPath = join(root, 'empty.json')
    writeFileSync(emptyRegistryPath, JSON.stringify({ schemaVersion: 1, name: 'Empty', updatedAt: new Date().toISOString(), modules: [] }))

    const service = new BoardService({
      ...bench.options(db),
      modulesDir: null,
      managedModulesDir: join(root, 'modules'),
      labs: {},
      updateDriver: fake.driver,
    })

    // Point official source to empty local file so zero network calls occur.
    db.prepare(`UPDATE module_sources SET enabled=0, url=? WHERE id='official'`).run(pathToFileURL(emptyRegistryPath).href)
    service.saveModuleSource('user:troy', { id: 'test-hub', name: 'Test Hub', url: pathToFileURL(registryPath).href, enabled: true })
    await service.syncModuleSources('user:troy', 'test-hub')
    await service.installModule('user:troy', { id: 'tools-alpha', sourceId: 'test-hub' })
    await service.installModule('user:troy', { id: 'tools-beta', sourceId: 'test-hub' })
    service.addBoard('user:troy', { name: 'k3-test', chips: [{ die: 'die0', serialPath: '/dev/ttyUSB0', alias: 'k3-test' }] })

    const port = 39100 + Math.floor(Math.random() * 500)
    const socketPath = join(root, 'boardd.sock')
    const server = await serve(service, {
      port,
      socketPath,
      uiDir: null,
    })
    const client = new BoardsClient(socketPath, 'user:troy')

    try {
      // 1. Stable channel with no tags -> status: 'no-tags', no alert badge
      let summary = await client.checkUpdates(false)
      expect(summary.boardlab.channel).toBe('stable')
      expect(summary.boardlab.status).toBe('no-tags')
      expect(summary.boardlab.updateAvailable).toBe(false)
      expect(summary.hasBoardlabUpdate).toBe(false)

      // 2. Push commit to main & switch to preview channel -> update-available
      fake.state.mainCommits.push({ sha: 'bbbb222', summary: 'feat: preview commit' })
      summary = await client.setUpdateChannel('preview')
      expect(summary.boardlab.channel).toBe('preview')
      expect(summary.boardlab.status).toBe('update-available')
      expect(summary.boardlab.behindCount).toBe(1)
      expect(summary.hasBoardlabUpdate).toBe(true)

      // 3. Switch back to stable, publish v0.1.1 -> update-available
      summary = await client.setUpdateChannel('stable')
      expect(summary.boardlab.status).toBe('no-tags')
      fake.state.remoteTags.push({ tag: 'v0.1.1', commit: 'cccc333' })
      summary = await client.checkUpdates(false)
      expect(summary.boardlab.status).toBe('update-available')
      expect(summary.boardlab.latestVersion).toBe('v0.1.1')
      expect(summary.hasBoardlabUpdate).toBe(true)

      // 4. Ignore v0.1.1 -> badge clears, but v0.1.2 auto-reappears
      summary = await client.ignoreUpdates({ scope: 'boardlab' })
      expect(summary.boardlab.ignored).toBe(true)
      expect(summary.hasBoardlabUpdate).toBe(false)
      fake.state.remoteTags.push({ tag: 'v0.1.2', commit: 'dddd444' })
      summary = await client.checkUpdates(false)
      expect(summary.boardlab.latestVersion).toBe('v0.1.2')
      expect(summary.boardlab.ignored).toBe(false)
      expect(summary.hasBoardlabUpdate).toBe(true)

      // 5. Lock-gated upgrade: blocked with 409 when any board holds a lease
      const lock = await service.lock('k3-test', 'user:troy', 'testing upgrade lock')
      await expect(client.upgradeBoardlab()).rejects.toThrow(/持锁中/)
      expect(fake.state.upgradeCalls).toBe(0)

      // 6. Unlock all boards -> upgrade succeeds and moves to up-to-date
      await service.unlockTarget('k3-test', { holder: 'user:troy', token: lock.token })
      const upg = await client.upgradeBoardlab()
      expect(upg.ok).toBe(true)
      expect(upg.toVersion).toBe('v0.1.2')
      expect(fake.state.upgradeCalls).toBe(1)
      summary = await client.updates()
      expect(summary.boardlab.status).toBe('up-to-date')
      expect(summary.hasBoardlabUpdate).toBe(false)

      // 7. Module updates: publish 1.0.1 for both Alpha and Beta
      const a101 = packTar(root, { ...modA100, version: '1.0.1' })
      const b101 = packTar(root, { ...modB100, version: '1.0.1' })
      baseRegistry.modules[0]!.versions.unshift({ version: '1.0.1', ...a101 })
      baseRegistry.modules[1]!.versions.unshift({ version: '1.0.1', ...b101 })
      writeRegistry(baseRegistry)

      summary = await client.checkUpdates(true)
      expect(summary.pendingModuleCount).toBe(2)
      expect(summary.modules.map(m => `${m.id}@${m.latestVersion}`)).toEqual(['tools-alpha@1.0.1', 'tools-beta@1.0.1'])

      // 8. Ignore single module (Alpha 1.0.1) -> pending drops to 1
      summary = await client.ignoreUpdates({ scope: 'module', id: 'tools-alpha', version: '1.0.1' })
      expect(summary.pendingModuleCount).toBe(1)
      expect(summary.modules.find(m => m.id === 'tools-alpha')?.ignored).toBe(true)
      expect(summary.modules.find(m => m.id === 'tools-beta')?.ignored).toBe(false)

      // 9. Bulk ignore remaining updates -> pending drops to 0
      summary = await client.ignoreUpdates({ scope: 'all-modules' })
      expect(summary.pendingModuleCount).toBe(0)
      expect(summary.modules.every(m => m.ignored)).toBe(true)

      // 10. Releasing a newer version (Alpha 1.0.2) automatically breaks the 1.0.1 ignore!
      const a102 = packTar(root, { ...modA100, version: '1.0.2' })
      baseRegistry.modules[0]!.versions.unshift({ version: '1.0.2', ...a102 })
      writeRegistry(baseRegistry)
      summary = await client.checkUpdates(true)
      expect(summary.pendingModuleCount).toBe(1)
      expect(summary.modules.find(m => m.id === 'tools-alpha')?.latestVersion).toBe('1.0.2')
      expect(summary.modules.find(m => m.id === 'tools-alpha')?.ignored).toBe(false)
      expect(summary.modules.find(m => m.id === 'tools-beta')?.ignored).toBe(true)

      // 11. Installing Alpha 1.0.2 removes it from pending; downgrading registry to 1.0.0 must NOT trigger update
      await service.installModule('user:troy', { id: 'tools-alpha', sourceId: 'test-hub', version: '1.0.2' })
      summary = await client.updates()
      expect(summary.modules.find(m => m.id === 'tools-alpha')).toBeUndefined()
      expect(summary.pendingModuleCount).toBe(0)

      baseRegistry.modules[0]!.versions = [{ version: '1.0.0', ...a100 }]
      writeRegistry(baseRegistry)
      summary = await client.checkUpdates(true)
      expect(summary.modules.find(m => m.id === 'tools-alpha')).toBeUndefined()

      // 12. Clear all ignores restores Beta 1.0.1 alert
      summary = await client.ignoreUpdates({ scope: 'clear' })
      expect(summary.pendingModuleCount).toBe(1)
      expect(summary.modules.find(m => m.id === 'tools-beta')?.ignored).toBe(false)
    } finally {
      await server.close()
      service.modulesManager.stopAll()
      db.close()
    }
  })
})
