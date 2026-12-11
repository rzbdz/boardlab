/**
 * The drivers boardd already had, offered through the kernel's contracts. These are the first providers: they keep
 * the exact behaviour of the code they came from, but the kernel no longer knows that a control is a Home Assistant
 * entity, a script or a local download port.
 */
import type { Slot } from '../../shared/types.ts'
import type { Provider, ProviderCall } from '../../kernel/provider.ts'
import { KernelError } from '../../kernel/errors.ts'
import type { HaClient, HaConfig } from '../ha.ts'
import { flashPartition, runFastbootCommand, stageAndContinue, type FastbootRunner, type ScriptRunner, type UsbDevice } from '../hardware.ts'
import type { MuxSession } from '../serial-mux.ts'

/** A power-cycle through a smart plug can take a while; anything longer is treated as hung. */
const SCRIPT_TIMEOUT_MS = 120_000

export interface ScriptPowerConfig { kind: 'script', slot: Slot, board: string | null }
export interface HaPowerConfig { kind: 'ha', slot: Slot, board: string | null, settle: boolean, ha: () => HaConfig }
export type PowerConfig = ScriptPowerConfig | HaPowerConfig

export interface LocalConsoleConfig { kind: 'local', alias: string, gateToken: string | null }
export type ConsoleConfig = LocalConsoleConfig

export interface LocalDownloadConfig { kind: 'local' }
export type DownloadConfig = LocalDownloadConfig

export interface PowerAnswer { message: string | null }

export interface BuiltinDeps {
  ha: HaClient
  scripts: ScriptRunner
  fastboot: FastbootRunner
  usb: () => UsbDevice[]
  mux: { open(alias: string, token?: string | null): Promise<MuxSession> }
  sleep: (ms: number) => Promise<void>
  fastbootSettleMs: () => number
}

export function builtinProviders(deps: BuiltinDeps): Provider[] {
  return [localProvider(deps)]
}

function localProvider(deps: BuiltinDeps): Provider {
  return {
    id: 'local',
    title: '本机',
    contracts: ['lab.power@1', 'lab.console@1', 'lab.download@1'],
    async call(call) {
      switch (call.contract.split('@')[0]) {
        case 'lab.power': return power(deps, call)
        case 'lab.console': return consoleSession(deps, call)
        case 'lab.download': return download(deps, call)
        default: throw new KernelError('unsupported', `本机不提供 ${call.contract}`)
      }
    },
  }
}

async function power(deps: BuiltinDeps, call: ProviderCall): Promise<PowerAnswer> {
  const config = call.config as PowerConfig
  const fastboot = call.method === 'enter-download'
  if (config.kind === 'script') {
    const script = (fastboot ? config.slot.fastbootScript : config.slot.resetScript)!
    const result = await deps.scripts.run(script, {
      BOARDS_SLOT: String(config.slot.slot),
      BOARDS_ACTION: fastboot ? 'fastboot' : 'reset',
      BOARDS_BOARD: config.board ?? '',
    }, SCRIPT_TIMEOUT_MS)
    const tail = result.output.split('\n').slice(-5).join('\n').slice(-500)
    if (result.timedOut) throw new KernelError('failed', `脚本超过 ${SCRIPT_TIMEOUT_MS / 1000} 秒没有结束，已终止${tail ? `：${tail}` : ''}`)
    if (result.code !== 0) throw new KernelError('failed', `脚本退出码 ${result.code ?? '未知'}${tail ? `：${tail}` : ''}`)
    return { message: tail || null }
  }
  const entity = (fastboot ? config.slot.fastbootEntity : config.slot.resetEntity)!
  await deps.ha.call(config.ha(), entity)
  // Otherwise a board already waiting in the boot ROM takes the next file at once and the late reset cuts it off.
  if (fastboot && config.settle) await deps.sleep(deps.fastbootSettleMs())
  return { message: null }
}

async function consoleSession(deps: BuiltinDeps, call: ProviderCall): Promise<unknown> {
  const config = call.config as ConsoleConfig
  const session = await deps.mux.open(config.alias, config.gateToken)
  if (call.method === 'log') {
    session.close()
    return session.history.slice(-Number(call.input.lines ?? 200))
  }
  return session
}

async function download(deps: BuiltinDeps, call: ProviderCall): Promise<unknown> {
  const usbPath = String(call.input.usbPath)
  if (call.method === 'present') return deps.usb().some(device => device.path === usbPath)
  if (call.method === 'status') {
    const device = deps.usb().find(item => item.path === usbPath)
    return {
      present: Boolean(device),
      usbPath,
      usbId: device?.usbId ?? null,
      serial: device?.serial ?? null,
      product: device?.product ?? null,
    }
  }
  if (call.method === 'flash') {
    const file = call.input.file as { path: string, sha256: string }
    const partition = String(call.input.partition)
    return flashPartition(deps.fastboot, usbPath, partition, file.path, {
      reboot: call.input.reboot === true,
      timeoutMs: call.input.timeoutMs as number | undefined,
    })
  }
  if (call.method === 'command') {
    const action = String(call.input.action) as 'erase' | 'reboot' | 'getvar'
    const arg = typeof call.input.arg === 'string' ? call.input.arg : undefined
    return runFastbootCommand(deps.fastboot, usbPath, action, arg, call.input.timeoutMs as number | undefined)
  }
  const file = call.input.file as { path: string, sha256: string }
  return stageAndContinue(deps.fastboot, usbPath, file.path, call.input.timeoutMs as number | undefined)
}
