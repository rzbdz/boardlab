/**
 * Local drivers boardd offers through the kernel's contracts (`lab.console@1` and `lab.download@1`).
 * Power control (`lab.power@1`) is always supplied by control modules.
 */
import type { Provider, ProviderCall } from '../../kernel/provider.ts'
import { KernelError } from '../../kernel/errors.ts'
import { flashPartition, runFastbootCommand, stageAndContinue, type FastbootRunner, type UsbDevice } from '../hardware.ts'
import type { ConsoleBackend } from '../console.ts'

export interface LocalConsoleConfig { kind: 'local', alias: string, gateToken: string | null }
export type ConsoleConfig = LocalConsoleConfig

export interface LocalDownloadConfig { kind: 'local' }
export type DownloadConfig = LocalDownloadConfig

export interface BuiltinDeps {
  fastboot: FastbootRunner
  usb: () => UsbDevice[]
  console: ConsoleBackend
}

export function builtinProviders(deps: BuiltinDeps): Provider[] {
  return [localProvider(deps)]
}

function localProvider(deps: BuiltinDeps): Provider {
  return {
    id: 'local',
    title: '本机',
    contracts: ['lab.console@1', 'lab.download@1'],
    async call(call) {
      switch (call.contract.split('@')[0]) {
        case 'lab.console': return consoleSession(deps, call)
        case 'lab.download': return download(deps, call)
        default: throw new KernelError('unsupported', `本机不提供 ${call.contract}`)
      }
    },
  }
}

async function consoleSession(deps: BuiltinDeps, call: ProviderCall): Promise<unknown> {
  const config = call.config as ConsoleConfig
  const session = await deps.console.open(config.alias, config.gateToken)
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
