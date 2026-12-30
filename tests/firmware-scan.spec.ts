import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/server/db.ts'
import { Registry } from '../src/kernel/registry.ts'
import { listModuleFirmware, resolveModuleFirmware } from '../src/server/modules/firmware.ts'
import { ModuleManager } from '../src/server/modules/manager.ts'

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// A fixed whole-second mtime, so that a file rewritten with the same size can be given back exactly the stat the
// hash cache saw.
const MTIME = 1_700_000_000

interface FileDecl { key: string, soc?: string }

function moduleAt(root: string, id: string, meta: { category: string, contracts: string[] }, files: FileDecl[]): Record<string, string> {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  const paths: Record<string, string> = {}
  for (const file of files) {
    paths[file.key] = join(dir, `${file.key}.bin`)
    writeFileSync(paths[file.key]!, `${id} ${file.key}`)
    utimesSync(paths[file.key]!, MTIME, MTIME)
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id, name: id, version: '0.1.0', entry: `${process.execPath} -e 0`, ...meta,
    ui: { title: id, files: files.map(file => ({ ...file, label: file.key, defaultPath: `${file.key}.bin` })) },
  }))
  return paths
}

const sha256 = (content: string) => createHash('sha256').update(content).digest('hex')

class ResolveError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}
const fail = (code: string, message: string): never => { throw new ResolveError(code, message) }
function refusal(run: () => unknown): { code: string, message: string } {
  try { run() } catch (error) { return { code: (error as ResolveError).code, message: (error as Error).message } }
  throw new Error('expected resolving to fail')
}

describe('module firmware', () => {
  it('lists the files of enabled firmware and scan modules by SoC and resolves them by purpose', async () => {
    const root = mkdtempSync(join(tmpdir(), 'firmware-scan-'))
    roots.push(root)
    const modules = join(root, 'modules')
    const firmware = { category: 'firmware', contracts: ['lab.firmware@1'] }
    const k3 = moduleAt(modules, 'firmware-k3', firmware, [{ key: 'fsbl', soc: 'k3' }])
    moduleAt(modules, 'firmware-k1', firmware, [{ key: 'fsbl', soc: 'k1' }])
    const scan = moduleAt(modules, 'scan-probe', { category: 'tools', contracts: ['lab.scan@1'] }, [{ key: 'probe' }, { key: 'fsbl', soc: 'k3' }])
    moduleAt(modules, 'firmware-off', firmware, [{ key: 'u-boot-opensbi', soc: 'k3' }])
    moduleAt(modules, 'plain-tool', { category: 'tools', contracts: [] }, [{ key: 'helper', soc: 'k3' }])
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(modules, db, new Registry())
    cleanups.push(async () => { await manager.stopAll(); db.close() })
    manager.toggle('firmware-off', false)

    const listed = listModuleFirmware(manager).map(item => `${item.soc}/${item.purpose}/${item.sha256}`).sort()
    expect(listed).toEqual([
      `k1/fsbl/${sha256('firmware-k1 fsbl')}`,
      `k3/fsbl/${sha256('firmware-k3 fsbl')}`,
      `k3/fsbl/${sha256('scan-probe fsbl')}`,
      `k3/probe/${sha256('scan-probe probe')}`,
    ])
    // A firmware module wins over a scan module offering the same file; a file without a SoC is for k3.
    expect(resolveModuleFirmware(manager, 'fsbl', 'k3', fail).path).toBe(k3.fsbl)
    expect(resolveModuleFirmware(manager, 'probe', 'k3', fail).path).toBe(scan.probe)
    expect(refusal(() => resolveModuleFirmware(manager, 'fsbl', null, fail))).toEqual({
      code: 'invalid', message: '有多个 SoC 的固件叫 fsbl，这块板的 SoC 未知',
    })
    expect(refusal(() => resolveModuleFirmware(manager, 'u-boot-opensbi', 'k3', fail))).toEqual({
      code: 'not-found', message: '没有已启用模块提供 k3 的固件 u-boot-opensbi（请在「模块」中安装并启用相应的固件或扫描模块）',
    })
  }, 20_000)

  function twoFirmwareModules() {
    const root = mkdtempSync(join(tmpdir(), 'firmware-hash-'))
    roots.push(root)
    const modules = join(root, 'modules')
    const firmware = { category: 'firmware', contracts: ['lab.firmware@1'] }
    const k1 = moduleAt(modules, 'firmware-k1', firmware, [{ key: 'fsbl', soc: 'k1' }])
    const k3 = moduleAt(modules, 'firmware-k3', firmware, [{ key: 'fsbl', soc: 'k3' }])
    const db = openDatabase(join(root, 'state.sqlite'))
    const manager = new ModuleManager(modules, db, new Registry())
    cleanups.push(async () => { await manager.stopAll(); db.close() })
    const listedSha = (soc: string) => listModuleFirmware(manager).find(item => item.soc === soc)?.sha256
    return { k1, k3, manager, listedSha }
  }

  it('hashes a changed file again when it is listed and when it is resolved', async () => {
    const { k1, k3, manager, listedSha } = twoFirmwareModules()

    expect(listedSha('k1')).toBe(sha256('firmware-k1 fsbl'))
    expect(listedSha('k3')).toBe(sha256('firmware-k3 fsbl'))

    // The listing caches hashes by size and mtime: a change of either is hashed again.
    writeFileSync(k1.fsbl!, 'a longer k1 fsbl')
    expect(listedSha('k1')).toBe(sha256('a longer k1 fsbl'))

    // Same size and mtime fool the cache, so resolving hashes the file it hands out itself.
    writeFileSync(k3.fsbl!, 'FIRMWARE-K3 FSBL')
    utimesSync(k3.fsbl!, MTIME, MTIME)
    expect(resolveModuleFirmware(manager, 'fsbl', 'k3', fail).sha256).toBe(sha256('FIRMWARE-K3 FSBL'))
  }, 20_000)

  // Root reads a file of mode 000, so the file cannot be made unreadable there.
  it.skipIf(process.getuid?.() === 0)('refuses a file that became unreadable after it was listed instead of handing out a stale hash', async () => {
    const { k1, manager, listedSha } = twoFirmwareModules()
    expect(listedSha('k1')).toBe(sha256('firmware-k1 fsbl'))
    chmodSync(k1.fsbl!, 0o000)
    cleanups.push(() => chmodSync(k1.fsbl!, 0o644))
    expect(refusal(() => resolveModuleFirmware(manager, 'fsbl', 'k1', fail))).toEqual({ code: 'invalid', message: `固件文件不可读：${k1.fsbl}` })
  }, 20_000)
})
