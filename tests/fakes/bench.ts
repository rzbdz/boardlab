/** Fake hardware bench (Home Assistant, serial-mux, USB, fastboot, slot scripts) shared by tests and UI preview. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../../src/server/db.ts'
import type { HaClient } from '../../src/server/ha.ts'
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

/** A bench of boards behind fake HA, serial-mux, USB and fastboot. */
export class Bench {
  calls: string[] = []
  usbPresent: UsbDevice[] = [{ path: '1-1', usbId: '1d6b:0002', serial: null, product: 'hub' }]
  listeners = new Map<string, Set<(data: Buffer) => void>>()
  sent: Array<{ alias: string, data: string }> = []
  staged = new Map<string, string>()
  offline = new Set<string>()
  devnum = 10
  /** serial-mux daemons by port; one daemon from before any scan already exists by default. */
  names: Map<string, string>
  stopped: string[] = []
  started: Array<[string, string]> = []
  /** serial-mux input gates by alias: the token input needs, and the note refused clients see. */
  gates = new Map<string, { token: string, note: string }>()
  /** Daemons from a serial-mux that has no input gate. */
  oldMux = new Set<string>()
  /** Slot scripts run, with the environment boardd gave them. */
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

  ha: HaClient = {
    verify: async config => { if (config.token !== 'secret-token-value') throw new Error('Home Assistant 拒绝了令牌（401）'); return 'API running；Lab 2026.10' },
    call: async (_config, entity) => {
      this.calls.push(entity)
      const [, slotText, kind] = entity.match(/board_(\d+)_(reset|fastboot_mode)$/)!
      this.press(Number(slotText), kind === 'reset' ? 'reset' : 'fastboot')
    },
    discover: async () => ({ devices: [], slots: [], unassigned: [] }),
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
        if (this.oldMux.has(alias)) {
          if (gate) throw new Error(`serial-mux ${alias} 版本太旧，不支持输入闸门；升级 serial-mux 后重启这个守护进程`)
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
    overrides: { modulesDir?: string | null } = {},
  ): ServiceOptions {
    const backend = this.consoleBackend()
    return {
      db,
      ha: this.ha,
      console: () => backend,
      hardware: {
        usb: () => [...this.usbPresent],
        serialAdapters: () => this.adapters(),
        // A script acts like its slot's button; `exit N` in it fails the run with that code.
        scripts: {
          run: async (script, env) => {
            this.scriptRuns.push({ script, env })
            const code = Number(script.match(/exit (\d+)/)?.[1] ?? 0)
            if (!code) this.press(Number(env.BOARDS_SLOT), env.BOARDS_ACTION === 'fastboot' ? 'fastboot' : 'reset')
            return { code, output: script.match(/echo (.*)/)?.[1] ?? '', timedOut: false }
          },
        },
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
