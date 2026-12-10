/** Builds an offline local module registry and fake installable .tar.gz packages inside the preview temp dir. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ModuleManifest, RegistryDocument, RegistryModuleEntry, RegistryModuleVersion } from '../src/shared/types.ts'

export interface PreviewHub {
  registryUrl: string
  emptyRegistryUrl: string
  localSampleDir: string
  bumpModules(ids?: string[]): Array<{ id: string, version: string }>
  resetRegistry(): void
}

interface FakePackageSpec {
  manifest: ModuleManifest
  author: string
  description: string
  extraVersions?: string[]
  extraFiles?: Record<string, string>
  script: string
}

function powerBridgeScript(benchSockPath: string, kind: 'ha' | 'script'): string {
  return `import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

const SOCK = ${JSON.stringify(benchSockPath)}
function notifyBench(payload) {
  return new Promise((resolve) => {
    const sock = createConnection(SOCK)
    sock.on('connect', () => { sock.write(JSON.stringify(payload) + '\\n') })
    sock.on('data', () => { sock.end() })
    sock.on('close', () => resolve())
    sock.on('error', () => resolve())
  })
}

const rl = createInterface({ input: process.stdin })
rl.on('line', async (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  const method = msg.method || ''
  if (method === 'lab.power@1/reset' || method === 'lab.power@1/enter-download') {
    const action = method.endsWith('/reset') ? 'reset' : 'fastboot'
    const cfg = msg.params?.config || {}
    let slot = typeof cfg.slot === 'number' ? cfg.slot : Number(cfg.slot?.slot)
    if (!Number.isFinite(slot)) {
      const ent = cfg.resetEntity || cfg.fastbootEntity || cfg.entity || ''
      const m = String(ent).match(/board_(\\d+)_/)
      if (m) slot = Number(m[1])
    }
    if (Number.isFinite(slot)) await notifyBench({ slot, action, kind: ${JSON.stringify(kind)} })
    const message = ${JSON.stringify(kind)} === 'script' ? 'mijia-plug off-on ok' : null
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message } }) + '\\n')
    return
  }
  if (method === 'action/test') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, message: 'API running；Lab 2026.10（预览模式）' } }) + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`
}

function dummyModuleScript(label: string): string {
  return `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'mcp/call') {
    const args = msg.params?.arguments || {}
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, module: ${JSON.stringify(label)}, tool: msg.params?.name, board: args.board ?? null, voltageV: 5.02, currentA: 1.48, powerW: 7.43 } }) + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, message: ${JSON.stringify(`${label} 已就绪（预览模式）`)} } }) + '\\n')
})
`
}

function packVersion(
  srcDir: string,
  archivePath: string,
  manifest: ModuleManifest,
  script: string,
  extraFiles?: Record<string, string>,
): RegistryModuleVersion {
  mkdirSync(srcDir, { recursive: true })
  writeFileSync(join(srcDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(srcDir, 'index.mjs'), script)
  for (const [relPath, content] of Object.entries(extraFiles ?? {})) {
    const abs = join(srcDir, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
  execFileSync('tar', ['-czf', archivePath, '-C', srcDir, '.'])
  const buf = readFileSync(archivePath)
  const sha256 = createHash('sha256').update(buf).digest('hex')
  return {
    version: manifest.version,
    downloadUrl: pathToFileURL(archivePath).href,
    sha256,
    publishedAt: new Date(Date.now() - 5 * 24 * 3_600_000).toISOString(),
  }
}

export function createPreviewHub(stateDir: string, benchSockPath: string): PreviewHub {
  const hubDir = join(stateDir, 'preview-hub')
  const pkgDir = join(hubDir, 'packages')
  const workDir = join(hubDir, 'work')
  mkdirSync(pkgDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  const hubConsoleUiDir = resolve('..', 'boardlab-hub', 'console', 'serial-mux', 'ui')
  const readConsoleUiFile = (name: string, fallback: string) => {
    const file = join(hubConsoleUiDir, name)
    return existsSync(file) ? readFileSync(file, 'utf8') : fallback
  }
  const consoleUiFiles = {
    'ui/index.html': readConsoleUiFile('index.html', '<!doctype html><html><body><pre>Console Preview</pre></body></html>'),
    'ui/style.css': readConsoleUiFile('style.css', 'html,body{margin:0;height:100%}'),
    'ui/terminal.js': readConsoleUiFile('terminal.js', ''),
    'ui/app.js': readConsoleUiFile('app.js', ''),
    'ui/workbench.html': readConsoleUiFile('workbench.html', '<!doctype html><html><body><pre>Console Workbench</pre></body></html>'),
    'ui/workbench.js': readConsoleUiFile('workbench.js', ''),
  }

  const specs: FakePackageSpec[] = [
    {
      manifest: {
        id: 'control-home-assistant',
        name: 'Home Assistant 电源控制',
        category: 'power',
        version: '1.0.0',
        description: '通过 Home Assistant 控制本地槽位的复位与 fastboot 按钮。',
        entry: 'node index.mjs',
        contracts: ['lab.power@1'],
        ui: {
          title: 'Home Assistant 连接',
          fields: [
            { key: 'url', label: '地址', type: 'string', placeholder: 'http://homeassistant.local:8123' },
            { key: 'token', label: '长期访问令牌', type: 'password' },
          ],
          actions: [{ id: 'test', label: '测试连接' }],
        },
      },
      author: 'BoardLab Team',
      description: '通过 Home Assistant 控制本地槽位的复位与 fastboot 按钮。',
      script: powerBridgeScript(benchSockPath, 'ha'),
    },
    {
      manifest: {
        id: 'control-custom-slots',
        name: '自定义脚本槽位',
        category: 'power',
        version: '1.0.0',
        description: '使用自定义复位或切换脚本接入继电器、智能插座等非 HA 槽位。',
        entry: 'node index.mjs',
        contracts: ['lab.power@1'],
        ui: {
          title: '脚本槽位',
          fields: [{ key: 'timeoutMs', label: '脚本超时（毫秒）', type: 'number', default: 15000 }],
        },
      },
      author: 'BoardLab Team',
      description: '使用自定义复位或切换脚本接入继电器、智能插座等非 HA 槽位。',
      script: powerBridgeScript(benchSockPath, 'script'),
    },
    {
      manifest: {
        id: 'tools-scan',
        name: '一键硬件扫描',
        category: 'tools',
        version: '1.0.0',
        description: '自动识别各槽位的串口、下载口与开发板型号并生成登记建议。',
        entry: 'node index.mjs',
        contracts: ['lab.scan@1'],
        ui: {
          title: '扫描参数',
          navTabs: [{ key: 'scan', label: '扫描', subtitle: '自动发现槽位对应的串口、下载口与开发板型号', icon: 'radar', order: 20, when: 'hasSlots' }],
          files: [{
            key: 'probe-firmware',
            label: 'K3 型号探测固件',
            description: '扫描时加载到内存以读取 K3 开发板型号（minor-board-info）。',
            defaultPath: 'files/minor-board-info.bin',
            accept: '.bin,.itb',
            maxSizeMb: 16,
          }],
          fields: [
            { key: 'rounds', label: '验证轮数', type: 'number', default: 2 },
            { key: 'waitSeconds', label: '串口等待超时（秒）', type: 'number', default: 5 },
            { key: 'probeSoc', label: '探测芯片架构', type: 'string', default: 'k3', placeholder: 'k3' },
          ],
          actions: [{ id: 'inspect', label: '检查扫描环境' }],
        },
      },
      author: 'BoardLab Team',
      description: '自动识别各槽位的串口、下载口与开发板型号并生成登记建议。',
      extraFiles: {
        'files/minor-board-info.bin': 'BOARDLAB-PREVIEW-MINOR-BOARD-INFO-FIRMWARE\n'.repeat(64),
      },
      script: dummyModuleScript('一键硬件扫描'),
    },
    {
      manifest: {
        id: 'firmware-default',
        name: '默认启动固件',
        category: 'firmware',
        version: '1.0.0',
        description: '提供 K3 开发板内存启动所需的默认 FSBL、OpenSBI 与 U-Boot 固件文件。',
        entry: 'node index.mjs',
        contracts: ['lab.firmware@1'],
        ui: {
          title: '内置固件文件',
          files: [
            { key: 'fsbl', label: 'FSBL（一级引导）', description: '上电或 fastboot 阶段首先加载的引导固件。', defaultPath: 'files/fsbl.bin', accept: '.bin', maxSizeMb: 8 },
            { key: 'opensbi', label: 'OpenSBI（fw_dynamic.itb）', description: 'RISC-V SBI 运行时镜像。', defaultPath: 'files/fw_dynamic.itb', accept: '.itb,.bin', maxSizeMb: 16 },
            { key: 'uboot', label: 'U-Boot（u-boot.itb）', description: '用于 TFTP 或内存启动内核的 U-Boot 镜像。', defaultPath: 'files/u-boot.itb', accept: '.itb,.bin', maxSizeMb: 32 },
          ],
        },
      },
      author: 'BoardLab Team',
      description: '提供 K3 开发板内存启动所需的默认 FSBL、OpenSBI 与 U-Boot 固件文件。',
      extraFiles: {
        'files/fsbl.bin': 'BOARDLAB-PREVIEW-FSBL-BIN\n'.repeat(128),
        'files/fw_dynamic.itb': 'BOARDLAB-PREVIEW-OPENSBI-ITB\n'.repeat(256),
        'files/u-boot.itb': 'BOARDLAB-PREVIEW-UBOOT-ITB\n'.repeat(512),
      },
      script: dummyModuleScript('默认启动固件'),
    },
    {
      manifest: {
        id: 'tools-power-meter',
        name: '功耗采集模块',
        category: 'tools',
        version: '0.3.0',
        description: '通过 INA226 / USB 电流表记录开发板启动与负载功耗曲线。',
        entry: 'node index.mjs',
        contracts: ['lab.telemetry@1'],
        mcp: {
          tools: [
            {
              name: 'read_power',
              description: '读取指定开发板当前实时电压、电流与功耗（预览模拟数据）',
              readOnlyHint: true,
              inputSchema: {
                type: 'object',
                properties: {
                  board: { type: 'string', description: '目标开发板名称' },
                },
                required: ['board'],
              },
            },
          ],
        },
        ui: {
          title: '功耗采样配置',
          fields: [
            { key: 'intervalMs', label: '采样间隔（毫秒）', type: 'number', default: 200 },
            { key: 'shuntOhms', label: '采样电阻（欧姆）', type: 'string', default: '0.1' },
          ],
          actions: [{ id: 'test', label: '检测采样器' }],
        },
      },
      author: 'SpacemiT Lab',
      description: '通过 INA226 / USB 电流表记录开发板启动与负载功耗曲线。',
      extraVersions: ['0.2.0'],
      script: dummyModuleScript('功耗采集模块'),
    },
    {
      manifest: {
        id: 'notify-webhook',
        name: 'Webhook 通知',
        category: 'notify',
        version: '1.1.0',
        description: '在拿锁、抢锁、扫描完成或启动失败时向群机器人推送消息。',
        entry: 'node index.mjs',
        contracts: ['lab.notify@1'],
        ui: {
          title: 'Webhook 推送',
          fields: [
            { key: 'webhookUrl', label: '机器人地址', type: 'string', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...' },
            { key: 'onlyFailures', label: '仅推送失败与抢锁事件', type: 'boolean', default: false },
          ],
          actions: [{ id: 'test', label: '发送测试消息' }],
        },
      },
      author: 'BoardLab Team',
      description: '在拿锁、抢锁、扫描完成或启动失败时向群机器人推送消息。',
      script: dummyModuleScript('Webhook 通知'),
    },
    {
      manifest: {
        id: 'lab-bmc-bridge',
        name: '远程机房 BMC 桥接',
        category: 'lab',
        version: '0.4.2',
        description: '将远端机房的 BMC 设备接入本地列表，支持串口查看与内存启动。',
        entry: 'node index.mjs',
        contracts: ['lab.remote@1'],
        ui: {
          title: '远程机房连接',
          fields: [
            { key: 'endpoint', label: 'BMC 地址', type: 'string', placeholder: 'http://bmc.lab.internal:8080' },
            { key: 'syncIntervalSec', label: '同步周期（秒）', type: 'number', default: 60 },
          ],
          actions: [{ id: 'test', label: '测试 BMC 连接' }],
        },
      },
      author: 'SpacemiT Lab',
      description: '将远端机房的 BMC 设备接入本地列表，支持串口查看与内存启动。',
      script: dummyModuleScript('远程机房 BMC 桥接'),
    },
    {
      manifest: {
        id: 'console-serial-mux',
        name: 'Serial-Mux 控制台',
        category: 'console',
        version: '0.1.0',
        description: '官方串口控制台工作台，支持多芯片切换、清屏与锁控输入。',
        entry: 'node index.mjs',
        contracts: ['lab.console@1'],
        capabilities: ['console-backend'],
        ui: {
          title: '控制台设置',
          editMode: true,
          navTabs: [
            {
              key: 'console-serial-mux',
              label: '控制台',
              icon: 'terminal',
              order: 20,
              when: 'always',
              entry: 'ui/workbench.html',
              layout: 'full',
            },
          ],
          consoleView: { label: '控制台', entry: 'ui/index.html' },
          fields: [
            { key: 'serialMuxBin', label: 'serial-mux 路径', type: 'string', placeholder: '留空则自动探测（系统优先）', optional: true },
            { key: 'serialMuxHome', label: '运行目录', type: 'string', placeholder: '~/.serial-mux', optional: true },
          ],
          actions: [{ id: 'env-status', label: '检查环境' }],
        },
      },
      author: 'BoardLab Team',
      description: '官方串口控制台工作台，支持多芯片切换、清屏与锁控输入。',
      extraFiles: consoleUiFiles,
      script: dummyModuleScript('Serial-Mux 控制台'),
    },
    {
      manifest: {
        id: 'console-alt-demo',
        name: '第三方串口后端示例',
        category: 'console',
        version: '0.1.0',
        description: '示例替代串口后端模块（声明 console-backend），用于演示与 Serial-Mux 的底层串口互斥切换。',
        entry: 'node index.mjs',
        contracts: ['lab.console@1'],
        capabilities: ['console-backend'],
        ui: {
          title: '串口后端设置',
          consoleView: { label: '替代后端终端', entry: 'ui/index.html' },
        },
      },
      author: 'Community',
      description: '示例替代串口后端模块（声明 console-backend），用于演示与 Serial-Mux 的底层串口互斥切换。',
      extraFiles: consoleUiFiles,
      script: dummyModuleScript('第三方串口后端示例'),
    },
    {
      manifest: {
        id: 'console-nyterm-demo',
        name: 'nyterm 扩展终端',
        category: 'console',
        version: '0.1.0',
        description: '不占用底层串口后端的扩展终端模块，可与 Serial-Mux 同时启用并在板子抽屉中并存。',
        entry: 'node index.mjs',
        contracts: ['lab.console@1'],
        ui: {
          title: 'nyterm 设置',
          consoleView: { label: 'nyterm', entry: 'ui/index.html' },
        },
      },
      author: 'Community',
      description: '不占用底层串口后端的扩展终端模块，可与 Serial-Mux 同时启用并在板子抽屉中并存。',
      extraFiles: consoleUiFiles,
      script: dummyModuleScript('nyterm 扩展终端'),
    },
  ]

  const modules: RegistryModuleEntry[] = specs.map(spec => {
    const versions: RegistryModuleVersion[] = []
    for (const ver of [spec.manifest.version, ...(spec.extraVersions ?? [])]) {
      const m: ModuleManifest = { ...spec.manifest, version: ver }
      const srcDir = join(workDir, `${m.id}-${ver}`)
      const archivePath = join(pkgDir, `${m.id}-${ver}.tar.gz`)
      versions.push(packVersion(srcDir, archivePath, m, spec.script, spec.extraFiles))
    }
    return {
      id: spec.manifest.id,
      name: spec.manifest.name,
      category: spec.manifest.category,
      description: spec.description,
      author: spec.author,
      contracts: spec.manifest.contracts,
      versions,
    }
  })

  const registryPath = join(hubDir, 'registry.json')
  const initialModules: RegistryModuleEntry[] = modules.map(entry => ({
    ...entry,
    versions: entry.versions.map(v => ({ ...v })),
  }))
  const registryDoc: RegistryDocument = { schemaVersion: 1, name: '本地预览源', updatedAt: new Date().toISOString(), modules }
  writeFileSync(registryPath, JSON.stringify(registryDoc, null, 2))

  const specById = new Map(specs.map(spec => [spec.manifest.id, spec]))

  function nextPatchVersion(current: string): string {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current.trim())
    if (!m) return '1.0.1'
    return `${Number(m[1])}.${Number(m[2])}.${Number(m[3]) + 1}`
  }

  function bumpModules(ids?: string[]): Array<{ id: string, version: string }> {
    const targetIds = ids && ids.length > 0 ? new Set(ids) : null
    const bumped: Array<{ id: string, version: string }> = []
    for (const entry of registryDoc.modules) {
      if (targetIds && !targetIds.has(entry.id)) continue
      const spec = specById.get(entry.id)
      if (!spec) continue
      const latest = entry.versions[0]?.version ?? spec.manifest.version
      const nextVer = nextPatchVersion(latest)
      const nextManifest: ModuleManifest = { ...spec.manifest, version: nextVer }
      const srcDir = join(workDir, `${entry.id}-${nextVer}`)
      const archivePath = join(pkgDir, `${entry.id}-${nextVer}.tar.gz`)
      const packed = packVersion(srcDir, archivePath, nextManifest, spec.script, spec.extraFiles)
      packed.publishedAt = new Date().toISOString()
      entry.versions.unshift(packed)
      bumped.push({ id: entry.id, version: nextVer })
    }
    if (bumped.length > 0) {
      registryDoc.updatedAt = new Date().toISOString()
      writeFileSync(registryPath, JSON.stringify(registryDoc, null, 2))
    }
    return bumped
  }

  function resetRegistry(): void {
    registryDoc.modules = initialModules.map(entry => ({
      ...entry,
      versions: entry.versions.map(v => ({ ...v })),
    }))
    registryDoc.updatedAt = new Date().toISOString()
    writeFileSync(registryPath, JSON.stringify(registryDoc, null, 2))
  }

  const emptyRegistryPath = join(hubDir, 'empty-registry.json')
  const emptyDoc: RegistryDocument = { schemaVersion: 1, name: '离线占位', updatedAt: new Date().toISOString(), modules: [] }
  writeFileSync(emptyRegistryPath, JSON.stringify(emptyDoc, null, 2))

  // Also create an unpacked local sample module directory for testing the "本地安装" dialog.
  const localSampleDir = join(stateDir, 'preview-local-module')
  mkdirSync(localSampleDir, { recursive: true })
  const localManifest: ModuleManifest = {
    id: 'tools-uart-capture',
    name: '串口日志归档',
    category: 'tools',
    version: '0.1.0',
    description: '本地示例模块：按租约自动归档串口输出为带时间戳的日志文件。',
    entry: 'node index.mjs',
    contracts: ['lab.console@1'],
    ui: {
      title: '归档设置',
      fields: [{ key: 'maxMb', label: '单文件上限（MB）', type: 'number', default: 50 }],
    },
  }
  writeFileSync(join(localSampleDir, 'manifest.json'), JSON.stringify(localManifest, null, 2))
  writeFileSync(join(localSampleDir, 'index.mjs'), dummyModuleScript('串口日志归档'))

  return {
    registryUrl: pathToFileURL(registryPath).href,
    emptyRegistryUrl: pathToFileURL(emptyRegistryPath).href,
    localSampleDir,
    bumpModules,
    resetRegistry,
  }
}
