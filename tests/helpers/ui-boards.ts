import type { Board, BoardRemote, Chip, ModuleInfo } from '../../src/shared/types.ts'

export const YOU = 'user:you'

export function chip(die: string, online = true): Chip {
  return {
    board: 'b', die, serialPath: null, baud: 115200, alias: `alias-${die}`, downloadUsbPath: null, usbId: null,
    lastSeenAt: null, online, gateError: null,
  }
}

export function testBoard(options: {
  name?: string
  chips?: Chip[]
  holder?: string | null
  waiters?: string[]
  remote?: Partial<BoardRemote> | null
} = {}): Board {
  const name = options.name ?? 'b'
  const remote = options.remote ?? null
  return {
    name,
    slot: remote ? null : 1,
    serial: null,
    product: null,
    baseMac: null,
    soc: null,
    notes: null,
    source: remote ? 'remote' : 'scan',
    mode: 'normal',
    chips: options.chips ?? [chip('die0')],
    lease: options.holder
      ? { id: 'l1', board: name, holder: options.holder, purpose: '', startedAt: '2026-01-01T00:00:00Z', status: 'held', endedAt: null, endReason: null }
      : null,
    waiters: (options.waiters ?? []).map((holder, index) => ({ id: `w${index}`, board: name, holder, purpose: '', queuedAt: '2026-01-01T00:00:00Z' })),
    lastSeenAt: null,
    remote: remote && {
      moduleId: 'remote-peer',
      peerId: 'pr_00000000',
      peerLabel: 'lab',
      remoteBoard: name,
      remoteSlot: null,
      connected: true,
      canReset: true,
      canFastboot: true,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: true, steal: false },
      ...remote,
    },
  }
}

export function moduleInfo(id: string, options: { enabled?: boolean, view?: boolean | string, backend?: boolean } = {}): ModuleInfo {
  return {
    enabled: options.enabled ?? true,
    running: true,
    dir: '',
    pid: null,
    status: 'active',
    manifest: {
      id, name: id, version: '1.0.0', category: 'console', entry: 'index.js', contracts: [],
      capabilities: options.backend ? ['console-backend'] : [],
      ui: {
        title: id,
        consoleView: options.view ? { entry: 'index.html', ...(typeof options.view === 'string' ? { label: options.view } : {}) } : undefined,
      },
    },
  }
}
