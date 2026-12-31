import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main } from '../src/cli/main.ts'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { BoardService } from '../src/server/service.ts'
import { createGitUpdateDriver, parseRemoteSemverTags, type CurrentBuildInfo, type ExecFn, type UpdateCheckResult, type UpdateDriver } from '../src/server/updates.ts'
import { formatUpdateNotice } from '../src/server/mcp/args.ts'
import { BoardsClient } from '../src/shared/client.ts'
import { boundOffer, moduleUpdateOffer, newestOffer } from '../src/shared/market.ts'
import { compareSemver } from '../src/shared/semver.ts'
import type { MarketModuleSourceOffer, ModuleManifest, RegistryDocument, UpdateChannel, UpgradeResult } from '../src/shared/types.ts'
import { Bench } from './fakes/bench.ts'
import { freePort } from './helpers/ports.ts'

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

describe('the market offer a module follows', () => {
  const offer = (sourceId: string, latestVersion: string, builtin = false): MarketModuleSourceOffer => ({
    sourceId, sourceName: sourceId, builtin, latestVersion, versions: [],
  })

  it('takes the newest version by semver, and the first source on a tie', () => {
    expect(newestOffer([offer('official', '1.2.0', true), offer('team', '1.10.0'), offer('nightly', '1.9.0')]).sourceId).toBe('team')
    expect(newestOffer([offer('official', '1.0.0-rc.1', true), offer('team', '1.0.0')]).sourceId).toBe('team')
    expect(newestOffer([offer('official', '1.10.0', true), offer('team', 'v1.10.0')]).sourceId).toBe('official')
  })

  it('binds a module to its own source, a module installed without a source to the newest offer', () => {
    const sources = [offer('official', '1.0.0', true), offer('team', '2.0.0')]
    expect(boundOffer(sources, 'official')?.sourceId).toBe('official')
    expect(boundOffer(sources, 'gone')).toBeUndefined()
    expect(boundOffer(sources, null)?.sourceId).toBe('team')
    expect(boundOffer([], null)).toBeUndefined()
  })

  it('offers an update only when the bound offer is newer than the installed version', () => {
    const sources = [offer('official', '1.0.0', true), offer('team', '2.0.0')]
    expect(moduleUpdateOffer(sources, null, '1.5.0')?.sourceId).toBe('team')
    expect(moduleUpdateOffer(sources, 'official', '0.9.0')?.sourceId).toBe('official')
    expect(moduleUpdateOffer(sources, 'official', '1.0.0')).toBeNull()
    expect(moduleUpdateOffer(sources, null, '2.0.0')).toBeNull()
    expect(moduleUpdateOffer(sources, null, '3.0.0')).toBeNull()
    expect(moduleUpdateOffer(sources, 'gone', '0.1.0')).toBeNull()
  })
})

describe('module updates for a module several sources offer', () => {
  async function start() {
    const root = makeTempDir()
    const db = openDatabase(join(root, 'boards.sqlite'))
    const manifest = (version: string): ModuleManifest => ({
      id: 'tools-demo', name: 'Demo 工具', category: 'tools', version, entry: 'node index.mjs', contracts: [],
    })
    const writeSource = (file: string, name: string, version: string) => {
      const pkg = packTar(root, manifest(version))
      const path = join(root, file)
      writeFileSync(path, JSON.stringify({
        schemaVersion: 1, name, updatedAt: new Date().toISOString(),
        modules: [{ id: 'tools-demo', name: 'Demo 工具', category: 'tools', contracts: [], versions: [{ version, ...pkg }] }],
      } satisfies RegistryDocument))
      return pathToFileURL(path).href
    }
    const localCopy = (version: string) => {
      const dir = join(root, `local-${version}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest(version)))
      writeFileSync(join(dir, 'index.mjs'), '')
      return dir
    }
    const service = new BoardService({ ...new Bench([]).options(db), modulesDir: null, managedModulesDir: join(root, 'modules') })
    db.prepare(`UPDATE module_sources SET enabled=0, url=? WHERE id='official'`).run(writeSource('official.json', 'Official', '0.1.0'))
    // Sources sort by name: A 源 (1.2.0) comes first, B 源 offers the newer 1.10.0.
    service.saveModuleSource('user:troy', { id: 'first', name: 'A 源', url: writeSource('first.json', 'A', '1.2.0'), enabled: true })
    service.saveModuleSource('user:troy', { id: 'second', name: 'B 源', url: writeSource('second.json', 'B', '1.10.0'), enabled: true })
    await service.syncModuleSources('user:troy')
    const socketPath = join(root, 'boardd.sock')
    const server = await serve(service, { port: await freePort(), socketPath, uiDir: null })
    cleanups.push(async () => {
      await server.close()
      service.modulesManager.stopAll()
      db.close()
    })
    return { service, client: new BoardsClient(socketPath, 'user:troy'), localCopy, root }
  }

  /** What `boards updates` prints for the boardd in `stateDir`. */
  async function cliUpdates(stateDir: string): Promise<string> {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    try {
      await main(['updates', '--state-dir', stateDir, '--as', 'user:troy'])
    } finally {
      log.mockRestore()
    }
    return lines.join('\n')
  }

  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!()
  })

  it('offers the newest source for a module installed locally, and 更新全部 installs from it', async () => {
    const { service, client, localCopy, root } = await start()
    expect((await service.moduleMarket()).find(m => m.id === 'tools-demo')?.sources.map(s => s.sourceId)).toEqual(['first', 'second'])
    await service.installModule('user:troy', { localPath: localCopy('1.0.0'), mode: 'copy' })

    const summary = await client.updates()
    expect(summary.modules).toEqual([expect.objectContaining({
      id: 'tools-demo', currentVersion: '1.0.0', latestVersion: '1.10.0', sourceId: 'second', sourceName: 'B 源', ignored: false,
    })])
    expect(await cliUpdates(root)).toContain('模块 tools-demo (Demo 工具): v1.0.0 -> v1.10.0（B 源）')

    const ignored = await client.ignoreUpdates({ scope: 'module', id: 'tools-demo' })
    expect(ignored.modules[0]).toMatchObject({ latestVersion: '1.10.0', ignored: true })
    await client.ignoreUpdates({ scope: 'clear' })

    // 更新全部 installs each pending update from the source and version of the list.
    for (const item of (await client.updates()).modules.filter(m => !m.ignored)) {
      await client.installModule({ id: item.id, sourceId: item.sourceId, version: item.latestVersion })
    }
    const mod = service.modules().find(m => m.manifest.id === 'tools-demo')!
    expect([mod.installedVersion, mod.sourceId, mod.installKind]).toEqual(['1.10.0', 'second', 'registry'])
    expect((await client.updates()).modules).toEqual([])
  }, 20_000)

  it('offers nothing for a module installed at a version newer than every source', async () => {
    const { service, client, localCopy, root } = await start()
    await service.installModule('user:troy', { localPath: localCopy('2.0.0'), mode: 'copy' })
    expect((await client.updates()).modules).toEqual([])
    expect(await cliUpdates(root)).toContain('模块：全部已是最新版本')

    await service.installModule('user:troy', { localPath: localCopy('1.10.0'), mode: 'copy' })
    expect((await client.updates()).modules).toEqual([])
  }, 20_000)

  it('keeps a module installed from a source on that source', async () => {
    const { service, client } = await start()
    await service.installModule('user:troy', { id: 'tools-demo', sourceId: 'first', version: '1.2.0' })
    expect((await client.updates()).modules).toEqual([])
  }, 20_000)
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
      updateDriver: fake.driver,
    })

    // Point official source to empty local file so zero network calls occur.
    db.prepare(`UPDATE module_sources SET enabled=0, url=? WHERE id='official'`).run(pathToFileURL(emptyRegistryPath).href)
    service.saveModuleSource('user:troy', { id: 'test-hub', name: 'Test Hub', url: pathToFileURL(registryPath).href, enabled: true })
    await service.syncModuleSources('user:troy', 'test-hub')
    await service.installModule('user:troy', { id: 'tools-alpha', sourceId: 'test-hub' })
    await service.installModule('user:troy', { id: 'tools-beta', sourceId: 'test-hub' })
    service.addBoard('user:troy', { name: 'k3-test', chips: [{ die: 'die0', serialPath: '/dev/ttyUSB0', alias: 'k3-test' }] })

    const port = await freePort()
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

      // A held board remains an upgrade blocker even when its control module disappears
      // and the board is temporarily hidden from the normal board listing.
      service.saveSlot('user:troy', {
        slot: 9,
        module: 'fake-power',
        config: { resetEntity: 'switch.ctrl_001_board_9_reset' },
      })
      service.addBoard('user:troy', { name: 'hidden-power-board', slot: 9 })
      const hiddenLock = await service.lock('hidden-power-board', 'user:troy', 'module disable regression')
      service.kernel.registry.removeProvider('fake-power')
      await expect(client.upgradeBoardlab()).rejects.toThrow(/持锁中/)
      expect(fake.state.upgradeCalls).toBe(0)
      await service.unlockTarget('hidden-power-board', { holder: 'user:troy', token: hiddenLock.token })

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

function git(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeTempGitPair(): { root: string, bareDir: string, workDir: string, c1: string, c1Short: string } {
  const root = makeTempDir('updates-git-')
  const bareDir = join(root, 'origin.git')
  const workDir = join(root, 'checkout')
  mkdirSync(bareDir, { recursive: true })
  git(['init', '--bare', '-b', 'main'], bareDir)
  git(['clone', bareDir, workDir], root)
  git(['config', 'user.name', 'Test User'], workDir)
  git(['config', 'user.email', 'test@example.com'], workDir)
  writeFileSync(join(workDir, '.gitignore'), 'dist/\n')
  writeFileSync(join(workDir, 'package.json'), JSON.stringify({ name: 'boardlab-test', version: '0.1.0' }) + '\n')
  writeFileSync(join(workDir, 'README.md'), 'v1\n')
  git(['add', '.'], workDir)
  git(['commit', '-m', 'initial commit'], workDir)
  git(['push', '-u', 'origin', 'main'], workDir)
  const c1 = git(['rev-parse', 'HEAD'], workDir)
  const c1Short = git(['rev-parse', '--short', 'HEAD'], workDir)
  mkdirSync(join(workDir, 'dist'), { recursive: true })
  writeFileSync(join(workDir, 'dist', 'build-info.json'), JSON.stringify({
    version: '0.1.0',
    commit: c1,
    shortCommit: c1Short,
    tag: null,
    builtAt: '2026-01-01T00:00:00.000Z',
  }, null, 2) + '\n')
  return { root, bareDir, workDir, c1, c1Short }
}

function makeStubExec(calls: Array<{ cmd: string, args: string[] }>): ExecFn {
  return async (cmd, args, cwd, timeoutMs = 20_000) => {
    calls.push({ cmd, args: [...args] })
    if (cmd === 'pnpm') return 'ok'
    return await new Promise((resolvePromise, rejectPromise) => {
      execFile(cmd, args, { cwd, timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
        if (err) rejectPromise(new Error(`${stderr || stdout || err.message}`.trim()))
        else resolvePromise(String(stdout ?? '').trim())
      })
    })
  }
}

describe('running build snapshot, undeployed detection, and deploy-only upgrade', () => {
  it('snapshots running build-info.json at startup and ignores later rewrites', () => {
    const { workDir, c1, c1Short } = makeTempGitPair()
    const driver = createGitUpdateDriver(workDir)
    expect(driver.current()).toEqual({
      version: '0.1.0',
      commit: c1,
      shortCommit: c1Short,
      tag: null,
      builtAt: '2026-01-01T00:00:00.000Z',
    })

    // Advance HEAD and rewrite dist/build-info.json as a later build would.
    writeFileSync(join(workDir, 'README.md'), 'v2\n')
    git(['add', 'README.md'], workDir)
    git(['commit', '-m', 'second commit'], workDir)
    const c2 = git(['rev-parse', 'HEAD'], workDir)
    const c2Short = git(['rev-parse', '--short', 'HEAD'], workDir)
    writeFileSync(join(workDir, 'dist', 'build-info.json'), JSON.stringify({
      version: '0.2.0',
      commit: c2,
      shortCommit: c2Short,
      tag: 'v0.2.0',
      builtAt: '2026-01-02T00:00:00.000Z',
    }) + '\n')

    // Running build snapshot must stay at c1 while source() reflects HEAD (c2).
    expect(driver.current().commit).toBe(c1)
    expect(driver.current().shortCommit).toBe(c1Short)
    expect(driver.current().version).toBe('0.1.0')
    expect(driver.source?.().commit).toBe(c2)
    expect(driver.source?.().shortCommit).toBe(c2Short)
  })

  it('reports undeployed when HEAD is ahead of running build and equals origin/main, even if remote is unreachable', async () => {
    const { bareDir, workDir, c1Short } = makeTempGitPair()
    const driver = createGitUpdateDriver(workDir)

    // Advance checkout HEAD and push to origin/main without rebuilding/restarting.
    writeFileSync(join(workDir, 'README.md'), 'v2\n')
    git(['add', 'README.md'], workDir)
    git(['commit', '-m', 'feat: new commit'], workDir)
    git(['push', 'origin', 'main'], workDir)
    const c2Short = git(['rev-parse', '--short', 'HEAD'], workDir)

    const previewCheck = await driver.check('preview')
    expect(previewCheck.status).toBe('undeployed')
    expect(previewCheck.updateAvailable).toBe(true)
    expect(previewCheck.currentCommit).toBe(c1Short)
    expect(previewCheck.latestCommit).toBe(c2Short)

    // Remove the bare remote so git fetch/ls-remote fail; must still report undeployed.
    rmSync(bareDir, { recursive: true, force: true })
    const offlinePreview = await driver.check('preview')
    expect(offlinePreview.status).toBe('undeployed')
    expect(offlinePreview.updateAvailable).toBe(true)
    expect(offlinePreview.latestCommit).toBe(c2Short)

    const offlineStable = await driver.check('stable')
    expect(offlineStable.status).toBe('undeployed')
    expect(offlineStable.updateAvailable).toBe(true)
    expect(offlineStable.latestCommit).toBe(c2Short)
  })

  it('deploys without git fetch/pull in undeployed state, calls restart hook, and skips restart when lock callback blocks', async () => {
    const { bareDir, workDir, c1Short } = makeTempGitPair()
    const calls: Array<{ cmd: string, args: string[] }> = []
    let restartCount = 0
    const driver = createGitUpdateDriver(workDir, {
      exec: makeStubExec(calls),
      scheduleRestart: () => { restartCount += 1 },
    })

    // Advance HEAD and break remote so any network git op would fail.
    writeFileSync(join(workDir, 'README.md'), 'v2\n')
    git(['add', 'README.md'], workDir)
    git(['commit', '-m', 'feat: local pulled commit'], workDir)
    const c2Short = git(['rev-parse', '--short', 'HEAD'], workDir)
    rmSync(bareDir, { recursive: true, force: true })

    const res = await driver.upgrade('preview', c2Short)
    expect(res.ok).toBe(true)
    expect(res.deployOnly).toBe(true)
    expect(res.fromVersion).toBe(c1Short)
    expect(res.toVersion).toBe(c2Short)
    expect(res.restartScheduled).toBe(true)
    expect(restartCount).toBe(1)

    // Assert zero git fetch/pull/checkout/ls-remote calls occurred.
    const gitSubcmds = calls.filter(c => c.cmd === 'git').map(c => c.args[0])
    expect(gitSubcmds).toEqual(['status'])
    expect(calls.some(c => c.cmd === 'pnpm' && c.args[0] === 'install')).toBe(true)
    expect(calls.some(c => c.cmd === 'pnpm' && c.args[0] === 'run' && c.args[1] === 'build')).toBe(true)

    // Pre-restart lock callback returning a reason skips restart and returns ok with restartScheduled=false.
    restartCount = 0
    const blocked = await driver.upgrade('preview', c2Short, {
      canRestart: () => '当前有 1 块板子持锁中（k3-1）',
    })
    expect(blocked.ok).toBe(true)
    expect(blocked.restartScheduled).toBe(false)
    expect(blocked.message).toContain('持锁中')
    expect(restartCount).toBe(0)
  })

  it('goes through fetch/checkout/pull when checkout HEAD is behind origin/main', async () => {
    const { root, bareDir, workDir } = makeTempGitPair()
    const calls: Array<{ cmd: string, args: string[] }> = []
    let restartCount = 0
    const driver = createGitUpdateDriver(workDir, {
      exec: makeStubExec(calls),
      scheduleRestart: () => { restartCount += 1 },
    })

    // Push a newer commit from a second clone so workDir is behind origin/main.
    const otherDir = join(root, 'other')
    git(['clone', bareDir, otherDir], root)
    git(['config', 'user.name', 'Other'], otherDir)
    git(['config', 'user.email', 'other@example.com'], otherDir)
    writeFileSync(join(otherDir, 'README.md'), 'v2 from remote\n')
    git(['add', 'README.md'], otherDir)
    git(['commit', '-m', 'remote commit'], otherDir)
    git(['push', 'origin', 'main'], otherDir)
    const remoteShort = git(['rev-parse', '--short', 'HEAD'], otherDir)

    const check = await driver.check('preview')
    expect(check.status).toBe('update-available')
    expect(check.behindCount).toBe(1)
    expect(check.latestCommit).toBe(remoteShort)

    calls.length = 0
    const res = await driver.upgrade('preview', check.latestVersion)
    expect(res.ok).toBe(true)
    expect(res.deployOnly).toBe(false)
    expect(res.restartScheduled).toBe(true)
    expect(restartCount).toBe(1)

    const gitSubcmds = calls.filter(c => c.cmd === 'git').map(c => c.args[0])
    expect(gitSubcmds).toContain('fetch')
    expect(gitSubcmds).toContain('pull')
    expect(git(['rev-parse', '--short', 'HEAD'], workDir)).toBe(remoteShort)
  })

  it('service.updatesSummary reports undeployed locally without any network check and records deploy history', async () => {
    const { root, bareDir, workDir, c1Short } = makeTempGitPair()
    const calls: Array<{ cmd: string, args: string[] }> = []
    let restartCount = 0
    const driver = createGitUpdateDriver(workDir, {
      exec: makeStubExec(calls),
      scheduleRestart: () => { restartCount += 1 },
    })

    // Advance HEAD and delete remote; never call checkUpdates()!
    writeFileSync(join(workDir, 'README.md'), 'v2\n')
    git(['add', 'README.md'], workDir)
    git(['commit', '-m', 'feat: pulled without rebuild'], workDir)
    const c2Short = git(['rev-parse', '--short', 'HEAD'], workDir)
    rmSync(bareDir, { recursive: true, force: true })

    const db = openDatabase(join(root, 'boards.sqlite'))
    const bench = new Bench([])
    const service = new BoardService({
      ...bench.options(db),
      modulesDir: null,
      updateDriver: driver,
    })

    try {
      // Switch setting directly to preview without network check.
      db.prepare(`INSERT OR REPLACE INTO settings(key, value) VALUES('update.channel', 'preview')`).run()

      const summary = service.updatesSummary()
      expect(summary.boardlab.status).toBe('undeployed')
      expect(summary.boardlab.updateAvailable).toBe(true)
      expect(summary.hasBoardlabUpdate).toBe(true)
      expect(summary.boardlab.runningCommit).toBe(c1Short)
      expect(summary.boardlab.sourceCommit).toBe(c2Short)
      expect(summary.boardlab.checkedAt).toBeNull()
      expect(calls).toHaveLength(0)

      const notice = formatUpdateNotice(summary)
      expect(notice).toContain(c2Short)
      expect(notice).toContain('未部署')

      // Deploy via service.upgradeBoardlab: no network check, history records `(preview, 部署)`.
      const upg = await service.upgradeBoardlab('user:troy')
      expect(upg.ok).toBe(true)
      expect(upg.deployOnly).toBe(true)
      expect(upg.restartScheduled).toBe(true)
      expect(restartCount).toBe(1)
      expect(calls.filter(c => c.cmd === 'git').map(c => c.args[0])).toEqual(['status'])

      const actions = service.history(10).actions
      const rec = actions.find(a => a.kind === 'boardlab-upgrade')
      expect(rec?.detail).toBe(`${c1Short} → ${c2Short} (preview, 部署)`)
    } finally {
      service.modulesManager.stopAll()
      db.close()
    }
  })
})
