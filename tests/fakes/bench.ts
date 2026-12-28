/** Fake hardware bench (power providers, console backend, USB, fastboot) shared by tests and UI preview. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Provider } from '../../src/kernel/provider.ts'
import { openDatabase } from '../../src/server/db.ts'
import type { SerialAdapter, UsbDevice } from '../../src/server/hardware.ts'
import type { ConsoleBackend, ConsoleSession } from '../../src/server/console.ts'
import type { ServiceOptions } from '../../src/server/service.ts'

export interface BenchSlotWiring {
  slot: number
  serial: string[]
  usb: Array<{ path: string, usbId: string, product?: string, serial?: string }>
}

export interface BenchConfig {
  modulesDir?: string | null
  defaultNames?: Iterable<[string, string]>
  consoleHistory?: (alias: string) => string[]
  resetLog?: (link: string, slot: number) => string
  fastbootLog?: (link: string, slot: number) => string
}

/** A bench of boards behind fake power providers, console backend, USB and fastboot. */
export class Bench {
  calls: string[] = []
  powerCalls: Array<{ providerId: string, method: string, config: Record<string, unknown> }> = []
  usbPresent: UsbDevice[] = [{ path: '1-1', usbId: '1d6b:0002', serial: null, product: 'hub' }]
  listeners = new Map<string, Set<(data: Buffer) => void>>()
  sent: Array<{ alias: string, data: string }> = []
  staged = new Map<string, string>()
  offline = new Set<string>()
  devnum = 10
  /** Console daemons by port; one daemon from before any scan already exists by default. */
  names: Map<string, string>
  stopped: string[] = []
  started: Array<[string, string]> = []
  /** Console input gates by alias: the token input needs, and the note refused clients see. */
  gates = new Map<string, { token: string, note: string }>()
  /** Daemons from a console backend that has no input gate. */
  noGateAliases = new Set<string>()
  /** Script-like power invocations recorded with the slot environment. */
  scriptRuns: Array<{ script: string, env: Record<string, string> }> = []
  private readonly config: BenchConfig

  constructor(readonly wiring: BenchSlotWiring[], config: BenchConfig = {}) {
    this.config = config
    this.names = new Map<string, string>(config.defaultNames ?? [['/dev/serial/by-id/com260-uart', 'com260']])
  }

  adapters(): SerialAdapter[] {
    return this.wiring.flatMap(slot => slot.serial).sort().map(link => ({ link, device: `/dev/${link}`, usbPath: null, usbInterface: null }))
  }

  alias(link: string) { return this.names.get(link) ?? `unwatched-${link}` }

  emit(link: string, text: string) { this.listeners.get(this.alias(link))?.forEach(fn => fn(Buffer.from(text))) }

  /** What pressing a slot's reset or fastboot does to the boards wired to it. */
  press(slotNumber: number, kind: 'reset' | 'fastboot') {
    const slot = this.wiring.find(item => item.slot === slotNumber)
    if (!slot) return
    const paths = new Set(slot.usb.map(device => device.path))
    this.usbPresent = this.usbPresent.filter(device => !paths.has(device.path))
    if (kind === 'fastboot') {
      this.usbPresent.push(...slot.usb.map(device => ({ path: device.path, usbId: device.usbId, serial: '????????????', product: null, devnum: ++this.devnum })))
      slot.serial.forEach(link => this.emit(link, this.config.fastbootLog?.(link, slotNumber) ?? '\0\0sys: 0x10001200\r\nROM: usb download handler\r\n'))
    } else {
      slot.serial.forEach(link => this.emit(link, this.config.resetLog?.(link, slotNumber) ?? '\x1b[0mU-Boot SPL 2022.10\r\nbooting\r\n'))
    }
  }

  /** Create a fake `lab.power@1` provider that drives this bench's slots and records every call. */
  powerProvider(id = 'fake-power', title = 'Fake Power', sleep?: (ms: number) => Promise<void>): Provider {
    return {
      id,
      title,
      contracts: ['lab.power@1'],
      call: async call => {
        const cfg = (call.config && typeof call.config === 'object' ? call.config : {}) as Record<string, unknown>
        this.powerCalls.push({ providerId: id, method: call.method, config: cfg })
        const action: 'reset' | 'fastboot' = call.method === 'enter-download' ? 'fastboot' : 'reset'
        const slotObj = cfg.slot && typeof cfg.slot === 'object' ? cfg.slot as Record<string, unknown> : {}
        const slotNum = typeof cfg.slot === 'number' ? cfg.slot : Number(slotObj.slot)
        const entity = action === 'fastboot'
          ? (typeof cfg.fastbootEntity === 'string' ? cfg.fastbootEntity : typeof slotObj.fastbootEntity === 'string' ? slotObj.fastbootEntity : null)
          : (typeof cfg.resetEntity === 'string' ? cfg.resetEntity : typeof slotObj.resetEntity === 'string' ? slotObj.resetEntity : null)
        const script = action === 'fastboot'
          ? (typeof cfg.fastbootScript === 'string' ? cfg.fastbootScript : typeof slotObj.fastbootScript === 'string' ? slotObj.fastbootScript : null)
          : (typeof cfg.resetScript === 'string' ? cfg.resetScript : typeof slotObj.resetScript === 'string' ? slotObj.resetScript : null)
        if (entity) {
          this.calls.push(entity)
        } else {
          this.calls.push(`${id}:${action}:${slotNum}`)
        }
        if (script) {
          const env = {
            BOARDS_SLOT: String(slotNum),
            BOARDS_ACTION: action,
            BOARDS_BOARD: String(cfg.board ?? ''),
          }
          this.scriptRuns.push({ script, env })
          const tail = script.match(/echo (.*)/)?.[1] ?? ''
          const code = Number(script.match(/exit (\d+)/)?.[1] ?? 0)
          if (code) throw new Error(`脚本退出码 ${code}${tail ? `：${tail}` : ''}`)
          if (Number.isFinite(slotNum)) this.press(slotNum, action)
          return { message: tail || null }
        }
        for (const val of Object.values(cfg)) {
          if (typeof val === 'string') {
            const match = val.match(/exit (\d+)/)
            if (match && Number(match[1]) !== 0) {
              throw new Error(`退出码 ${match[1]}`)
            }
          }
        }
        if (Number.isFinite(slotNum)) this.press(slotNum, action)
        const settleMs = typeof cfg.settleMs === 'number' ? cfg.settleMs : 0
        if (action === 'fastboot' && settleMs > 0 && sleep) {
          await sleep(settleMs)
        }
        return { message: null }
      },
    }
  }

  consoleBackend(): ConsoleBackend {
    return {
      open: async (alias, token) => {
        const listeners = new Set<(data: Buffer) => void>()
        this.listeners.set(alias, this.listeners.get(alias) ?? new Set())
        const all = this.listeners.get(alias)!
        const session: ConsoleSession = {
          hello: { alias, device: null, baud: 115200, transport: 'serial' },
          history: this.config.consoleHistory ? this.config.consoleHistory(alias) : ['[t] old line'],
          send: data => {
            // A gated daemon drops input that does not carry its token.
            const gate = this.gates.get(alias)
            if (gate && gate.token !== token) return
            this.sent.push({ alias, data: String(data) })
            const str = String(data)
            let echoed: string
            if (str === '\x7f' || str === '\b') echoed = '\b \b'
            else if (str === '\x03') echoed = '^C\r\nroot@board:~# '
            else if (str.includes('\r') || str.includes('\n')) echoed = `${str.replace(/\r(?!\n)/g, '\r\n')}root@board:~# `
            else echoed = str
            setTimeout(() => all.forEach(fn => fn(Buffer.from(echoed))), 5)
          },
          onOutput: fn => { listeners.add(fn); all.add(fn); return () => all.delete(fn) },
          onClose: () => {},
          close: () => listeners.forEach(fn => all.delete(fn)),
        }
        return session
      },
      online: alias => !this.offline.has(alias),
      stopAll: async () => { const names = [...this.names.values()]; this.stopped.push(...names); this.names.clear(); this.gates.clear(); return names },
      start: async (adapter, alias) => {
        // A fresh daemon starts ungated.
        this.gates.delete(alias)
        for (const [link, name] of this.names) if (name === alias) this.names.delete(link)
        this.names.set(adapter.link, alias)
        this.started.push([adapter.link, alias])
        return alias
      },
      gate: async (alias, gate) => {
        if (this.noGateAliases.has(alias)) {
          if (gate) throw new Error(`串口守护进程 ${alias} 版本太旧，不支持输入闸门；升级后重启这个守护进程`)
          return
        }
        if (gate) this.gates.set(alias, gate); else this.gates.delete(alias)
      },
      stop: async alias => {
        for (const [link, name] of this.names) if (name === alias) { this.names.delete(link); this.stopped.push(alias) }
      },
    }
  }

  options(
    db: DatabaseSync = openDatabase(join(mkdtempSync(join(tmpdir(), 'boards-')), 'b.sqlite')),
    overrides: { modulesDir?: string | null, providers?: Provider[], sleep?: (ms: number) => Promise<void> } = {},
  ): ServiceOptions {
    const backend = this.consoleBackend()
    return {
      db,
      console: () => backend,
      sleep: overrides.sleep,
      providers: overrides.providers ?? [this.powerProvider('fake-power', 'Fake Power', overrides.sleep), this.powerProvider('fake-script', 'Fake Script', overrides.sleep)],
      hardware: {
        usb: () => [...this.usbPresent],
        serialAdapters: () => this.adapters(),
        fastboot: {
          run: async args => {
            const path = args[1]!.replace('usb:', '')
            if (args[2] === 'stage') { this.staged.set(path, args[3]!); return 'Sending OKAY' }
            const device = this.wiring.flatMap(slot => slot.usb).find(item => item.path === path)
            if (device?.product && device.serial) this.emit(device.serial, `minor-board-info: product_name=${device.product} i2c=2 addr=0x50 crc=ok\r\nminor-board-info: stopped\r\n`)
            return 'Resuming boot OKAY'
          },
        },
      },
      scanTiming: { windowMs: 20, quietMs: 5, settleMaxMs: 60, minorMs: 20, rounds: 2 },
      modulesDir: overrides.modulesDir !== undefined ? overrides.modulesDir : (this.config.modulesDir ?? null),
    }
  }
}
