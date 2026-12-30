/** Seeds realistic boards, leases, multi-day history, a finished scan with a proposal, and offline modules. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { BoardService } from '../src/server/service.ts'
import type { Bench, BenchSlotWiring } from '../tests/fakes/bench.ts'
import type { PreviewHub } from './preview-modules.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

export const PREVIEW_WIRING: BenchSlotWiring[] = [
  {
    slot: 0,
    serial: ['/dev/serial/by-id/usb-FTDI_k3_slot0_new-if00-port0'],
    usb: [{ path: '3-2.0', usbId: '361c:1001', product: 'k3_muse_book', serial: '/dev/serial/by-id/usb-FTDI_k3_slot0_new-if00-port0' }],
  },
  {
    slot: 1,
    serial: ['/dev/serial/by-id/usb-FTDI_k3_com260_slot1-if00-port0'],
    usb: [{ path: '3-2.1', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/usb-FTDI_k3_com260_slot1-if00-port0' }],
  },
  {
    slot: 2,
    serial: ['/dev/serial/by-id/usb-FTDI_k3_pico_slot2-if00-port0'],
    usb: [{ path: '3-2.2', usbId: '361c:1001', product: 'k3-pico-itx', serial: '/dev/serial/by-id/usb-FTDI_k3_pico_slot2-if00-port0' }],
  },
  {
    slot: 3,
    serial: [
      '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die0-if00-port0',
      '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die1-if01-port0',
    ],
    usb: [
      { path: '3-2.3', usbId: '361c:1001', product: 'k3_evb', serial: '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die0-if00-port0' },
      { path: '3-2.4', usbId: '361c:1001', product: 'k3_evb', serial: '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die1-if01-port0' },
    ],
  },
  {
    slot: 4,
    serial: ['/dev/serial/by-path/pci-0000:00:14.0-usb-0:4.2:1.0-port0'],
    usb: [],
  },
]

export const PREVIEW_DEFAULT_NAMES: Array<[string, string]> = [
  ['/dev/serial/by-id/usb-FTDI_k3_com260_slot1-if00-port0', 'k3_com260-slot1'],
  ['/dev/serial/by-id/usb-FTDI_k3_pico_slot2-if00-port0', 'k3-pico-itx-slot2'],
  ['/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die0-if00-port0', 'k3_evb-slot3-die0'],
  ['/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die1-if01-port0', 'k3_evb-slot3-die1'],
]

export function k3BootLines(alias: string): string[] {
  const model = alias.includes('com260') ? 'SpacemiT K3 COM260'
    : alias.includes('pico') ? 'SpacemiT K3 Pico-ITX'
      : alias.includes('evb') ? `SpacemiT K3 EVB (${alias.endsWith('die1') ? 'die1' : 'die0'})`
        : 'SpacemiT K3'
  return [
    'sys: 0x10001200  SpacemiT K3 BootROM v1.2',
    'FSBL: DDR5 4266MT/s training OK (8192 MiB)',
    'OpenSBI v1.5 (SpacemiT K3 RV64GCB_Zba_Zbb_Zbc_Zbs)',
    `U-Boot 2025.04-rc2 (${model})`,
    '[    0.000000] Linux version 6.14.0-rc5-k3-next (troy@byy) (riscv64-linux-gnu-gcc 14.2.0)',
    `[    0.000000] Machine model: ${model}`,
    '[    0.312408] spacemit-k3-pinctrl d401e000.pinctrl: initialized 128 pins',
    '[    0.648190] soc-timer d4014000.timer: registered 3 channels (0/1/2)',
    '[    1.184522] dwmac-spacemit cac80000.ethernet eth0: Link is Up - 1Gbps/Full',
    '[    1.742011] Run /sbin/init as init process',
    `root@${alias}:~# `,
  ]
}

export function k3ResetChunk(alias: string): string {
  return k3BootLines(alias).join('\r\n') + '\r\n'
}

export async function seedPreview(options: {
  service: BoardService
  db: DatabaseSync
  bench: Bench
  hub: PreviewHub
  stateDir: string
  localUser: string
  setNow: (ms: number | null) => void
}): Promise<void> {
  const { service, db, bench, hub, stateDir, localUser, setNow } = options
  // The four kinds of actor the page tells apart: the viewer, the viewer's agent, a person on another host and
  // that person's agent. The peer module adds the opaque `~` part to holders from other hosts.
  const yourAgent = (session: string) => `agent:${localUser.slice('user:'.length)}:claude/${session}`
  const remotePerson = 'user:a@lab-b~n_7c1e~tk_41d0'
  const remoteAgent = 'agent:a:codex/2f9c81d4@lab-b~n_7c1e~tk_41d0'
  const baseNow = Date.now()
  let clock = baseNow - 3 * DAY + 2 * HOUR
  const advance = (ms: number) => { clock += ms; setNow(clock) }
  setNow(clock)

  // Disable the built-in official source and point it at our offline empty registry so zero network calls happen.
  db.prepare(`UPDATE module_sources SET enabled=0, url=?, last_error=NULL WHERE id='official'`).run(hub.emptyRegistryUrl)
  service.saveModuleSource(localUser, {
    id: 'preview-local',
    name: '本地预览源',
    url: hub.registryUrl,
    enabled: true,
  })
  await service.syncModuleSources(localUser, 'preview-local')

  // Install the core modules through the service so slots, script slots, scan and console work, and history records installs.
  for (const modId of ['console-serial-mux', 'control-home-assistant', 'control-custom-slots', 'tools-scan', 'firmware-default']) {
    advance(40_000)
    await service.installModule(localUser, { id: modId, sourceId: 'preview-local' })
  }
  // Also link one local sample module so the installed grid visibly demonstrates the 「本地链接」 badge.
  advance(40_000)
  await service.installModule(localUser, { localPath: hub.localSampleDir, mode: 'link' })

  // Configure preview Home Assistant control module and discover its slots 0..3.
  advance(5 * 60_000)
  service.saveModuleConfig(localUser, 'control-home-assistant', {
    url: 'http://ha.preview.local:8123',
    token: 'secret-token-value',
  })
  await service.runModuleAction(localUser, 'control-home-assistant', 'discover')

  // Slot 4: reset-only manual slot (no fastbootScript).
  advance(3 * 60_000)
  service.saveSlot(localUser, {
    slot: 4,
    module: 'control-custom-slots',
    label: '米家智能插座',
    config: {
      resetScript: '#!/bin/sh\necho "mijia-plug slot4 off-on ok"',
    },
  })

  // Register boards on slots 1..4 (slot 0 stays empty for the pending scan proposal).
  advance(2 * 60_000)
  service.addBoard(localUser, {
    name: 'k3_com260-slot1',
    slot: 1,
    product: 'k3_com260',
    chips: [{
      die: 'die0',
      serialPath: '/dev/serial/by-id/usb-FTDI_k3_com260_slot1-if00-port0',
      alias: 'k3_com260-slot1',
      downloadUsbPath: '3-2.1',
      usbId: '361c:1001',
    }],
  })
  service.addBoard(localUser, {
    name: 'k3-pico-itx-slot2',
    slot: 2,
    product: 'k3-pico-itx',
    chips: [{
      die: 'die0',
      serialPath: '/dev/serial/by-id/usb-FTDI_k3_pico_slot2-if00-port0',
      alias: 'k3-pico-itx-slot2',
      downloadUsbPath: '3-2.2',
      usbId: '361c:1001',
    }],
  })
  service.addBoard(localUser, {
    name: 'k3_evb-slot3',
    slot: 3,
    product: 'k3_evb',
    chips: [
      {
        die: 'die0',
        serialPath: '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die0-if00-port0',
        alias: 'k3_evb-slot3-die0',
        downloadUsbPath: '3-2.3',
        usbId: '361c:1001',
      },
      {
        die: 'die1',
        serialPath: '/dev/serial/by-id/usb-FTDI_k3_evb_slot3_die1-if01-port0',
        alias: 'k3_evb-slot3-die1',
        downloadUsbPath: '3-2.4',
        usbId: '361c:1001',
      },
    ],
  })
  service.addBoard(localUser, {
    name: 'gemini',
    slot: 4,
    product: 'k3_gemini',
    chips: [{
      die: 'die0',
      serialPath: '/dev/serial/by-path/pci-0000:00:14.0-usb-0:4.2:1.0-port0',
      alias: 'gemini',
    }],
  })
  // Slot 4 gemini has die0 serial unbound (offline).
  bench.offline.add('gemini')

  // Prepare small fake boot image files in stateDir for historical RAM boot entries.
  const imgDir = join(stateDir, 'boot-images')
  mkdirSync(imgDir, { recursive: true })
  const kernelItb = join(imgDir, 'Image.itb')
  writeFileSync(kernelItb, 'fake-k3-kernel-fit-image')

  // --- Day -3: lin checks U-Boot on slot 2 ---
  advance(3 * HOUR)
  await service.lock('k3-pico-itx-slot2', 'user:lin', '验证 mainline U-Boot SPI 启动')
  advance(2 * 60_000)
  await service.reset('k3-pico-itx-slot2', { holder: 'user:lin' })
  advance(90_000)
  await service.send('k3-pico-itx-slot2', { holder: 'user:lin' }, { text: 'uname -a', wait: 'root@board', timeoutMs: 200 })
  advance(25 * 60_000)
  service.unlock('k3-pico-itx-slot2', { holder: 'user:lin' })

  // A record from before holders had two kinds keeps its old spelling and no owner.
  db.prepare(`INSERT INTO actions(at, actor, board, kind, detail, ok, message) VALUES(?, 'claude:0b7d5e21', 'k3-pico-itx-slot2', 'reset', NULL, 1, NULL)`)
    .run(new Date(clock + 60 * 60_000).toISOString())

  // --- Day -2: your claude runs a full RAM boot on k3_evb-slot3 ---
  clock = baseNow - 2 * DAY + 3 * HOUR
  setNow(clock)
  const evbLease = await service.lock('k3_evb-slot3', yourAgent('9f21c04a'), 'K3 EVB 双 die SMP 压测')
  const evbCaller = { holder: yourAgent('9f21c04a'), token: evbLease.token }
  advance(60_000)
  await service.fastboot('k3_evb-slot3', evbCaller)
  advance(45_000)
  await service.boot('k3_evb-slot3', evbCaller, { files: ['fsbl', 'u-boot-opensbi', kernelItb] })
  advance(3 * 60_000)
  await service.send('k3_evb-slot3', evbCaller, { die: 'die0', text: 'dmesg | grep -i smp', wait: 'root@board', timeoutMs: 200 })
  advance(40 * 60_000)
  service.unlock('k3_evb-slot3', evbCaller)

  // --- Day -2 afternoon: lin's codex hits a boot failure on slot 1, then localUser steals the lease ---
  advance(4 * HOUR)
  const failLease = await service.lock('k3_com260-slot1', 'agent:lin:codex/7e10b211', '测试 USB3 枚举稳定性')
  const failCaller = { holder: 'agent:lin:codex/7e10b211', token: failLease.token }
  advance(60_000)
  await service.fastboot('k3_com260-slot1', failCaller)
  advance(30_000)
  // Drop the download port so the 2nd stage fails and records a real failed boot action.
  bench.usbPresent = bench.usbPresent.filter(d => d.path !== '3-2.1')
  try {
    await service.boot('k3_com260-slot1', failCaller, { files: ['fsbl', kernelItb] })
  } catch {
    // Expected failure recorded in actions history.
  }
  advance(15 * 60_000)
  service.steal('k3_com260-slot1', localUser, '内存启动超时卡住，手动复位恢复')
  advance(90_000)
  await service.reset('k3_com260-slot1', { holder: localUser })
  advance(10 * 60_000)
  service.unlock('k3_com260-slot1', { holder: localUser })

  // --- Day -1: alice tests reset-only script slot 4, then localUser runs a scan on slot 0 ---
  clock = baseNow - 1 * DAY + 4 * HOUR
  setNow(clock)
  await service.lock('gemini', 'user:alice', '验证脚本槽位冷复位')
  advance(60_000)
  await service.reset('gemini', { holder: 'user:alice' })
  advance(8 * 60_000)
  service.unlock('gemini', { holder: 'user:alice' })

  advance(2 * HOUR)
  const scan = await service.startScan(localUser, { slots: [0], confirmed: true })
  for (let i = 0; i < 300 && service.scan(scan.id).status === 'running'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  // Keep gemini's die0 serial unbound after scan's restoreConsoles.
  bench.offline.add('gemini')

  // --- Earlier today: the remote person and their agent each use gemini ---
  clock = baseNow - 5 * HOUR
  setNow(clock)
  const remoteLease = await service.lock('gemini', remotePerson, '远端检查冷复位')
  advance(60_000)
  await service.reset('gemini', { holder: remotePerson, token: remoteLease.token })
  advance(5 * 60_000)
  service.unlock('gemini', { holder: remotePerson, token: remoteLease.token })
  advance(10 * 60_000)
  const remoteAgentLease = await service.lock('gemini', remoteAgent, '远端复位冒烟')
  advance(60_000)
  await service.reset('gemini', { holder: remoteAgent, token: remoteAgentLease.token })
  advance(3 * 60_000)
  service.unlock('gemini', { holder: remoteAgent, token: remoteAgentLease.token })

  // --- Today: active leases and queue ---
  clock = baseNow - 2 * HOUR
  setNow(clock)
  const slot1Lease = await service.lock('k3_com260-slot1', yourAgent('abac95e5-77e2-4c1b-9d0f-3a6b5c8e1f20'), 'soc-timer 计数器 0/1/2 实验')
  const slot1Caller = { holder: yourAgent('abac95e5-77e2-4c1b-9d0f-3a6b5c8e1f20'), token: slot1Lease.token }
  advance(3 * 60_000)
  await service.reset('k3_com260-slot1', slot1Caller)
  advance(2 * 60_000)
  await service.send('k3_com260-slot1', slot1Caller, { text: 'cat /proc/timer_list | head -n 20', wait: 'root@board', timeoutMs: 200 })
  advance(25 * 60_000)
  await service.lock('k3_com260-slot1', 'user:lin', '回归测试 PCIe MSI 中断', { queue: 'join' })
  advance(2 * 60_000)
  await service.lock('k3_com260-slot1', remotePerson, '远端验证 PCIe 驱动', { queue: 'join' })
  advance(2 * 60_000)
  await service.lock('k3_com260-slot1', remoteAgent, '远端跑 LTP 定时器用例', { queue: 'join' })
  advance(2 * 60_000)
  await service.lock('k3_com260-slot1', yourAgent('5d3e7f10-0c4a-4e8b-a1f2-6b9d2c7e4a33'), '对比 timer 频率', { queue: 'join' })

  advance(40 * 60_000)
  await service.lock('k3-pico-itx-slot2', localUser, '调试主线内核设备树')
  advance(5 * 60_000)
  await service.reset('k3-pico-itx-slot2', { holder: localUser })

  // Switch back to live wall-clock time and sync serial gates.
  setNow(null)
  await service.syncGates('k3_com260-slot1')
  await service.syncGates('k3-pico-itx-slot2')
}
