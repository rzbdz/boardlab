/**
 * Resolves named firmware images (such as `fsbl`, `u-boot-opensbi`, `minor-board-info`)
 * from enabled firmware and scan modules declaring `ui.files`.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Firmware, ModuleInfo } from '../../shared/types.ts'
import type { ModuleManager } from './manager.ts'

function isFirmwareSourceModule(mod: ModuleInfo): boolean {
  if (!mod.enabled) return false
  if (mod.manifest.category === 'firmware') return true
  return mod.manifest.contracts.some(c => c.startsWith('lab.firmware@') || c.startsWith('lab.scan@'))
}

export function listModuleFirmware(modules: ModuleManager): Firmware[] {
  const out: Firmware[] = []
  const ordered = [...modules.list()].sort((a, b) => {
    // Prefer official firmware-default and tools-scan ahead of third-party packs when keys match.
    const rank = (id: string) => (id === 'firmware-default' || id === 'tools-scan' ? 0 : 1)
    return rank(a.manifest.id) - rank(b.manifest.id) || a.manifest.id.localeCompare(b.manifest.id)
  })
  for (const mod of ordered) {
    if (!isFirmwareSourceModule(mod)) continue
    for (const decl of mod.manifest.ui?.files ?? []) {
      const resolved = modules.resolveFile(mod.manifest.id, decl.key)
      if (!resolved) continue
      out.push({
        soc: decl.soc ?? 'k3',
        purpose: decl.key,
        path: resolved.path,
        sha256: resolved.sha256,
        note: resolved.isCustom
          ? `来自模块 ${mod.manifest.name}（自定义上传）`
          : `来自模块 ${mod.manifest.name}`,
      })
    }
  }
  return out
}

export function resolveModuleFirmware(
  modules: ModuleManager,
  purpose: string,
  soc: string | null,
  onError: (code: 'not-found' | 'invalid', message: string) => never,
): Firmware {
  const matches = listModuleFirmware(modules).filter(
    item => item.purpose === purpose && (!soc || item.soc === soc),
  )
  if (!matches.length) {
    onError('not-found', `没有已启用模块提供${soc ? ` ${soc} 的` : ''}固件 ${purpose}（请安装并启用固件或扫描模块，例如 firmware-default、tools-scan）`)
  }
  const distinctSocs = new Set(matches.map(item => item.soc))
  if (!soc && distinctSocs.size > 1) {
    onError('invalid', `有多个 SoC 的固件叫 ${purpose}，这块板的 SoC 未知`)
  }
  const image = matches[0]!
  let actual: string
  try {
    actual = createHash('sha256').update(readFileSync(image.path)).digest('hex')
  } catch {
    onError('invalid', `固件文件不可读：${image.path}`)
  }
  return { ...image, sha256: actual }
}
