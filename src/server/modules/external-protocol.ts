/**
 * Boards an `external-boards` module serves on `GET /boards` of its IPC socket: `{ "boards": [Board, ...] }`.
 *
 * A module sends each board in the shape of `Board` (`src/shared/types.ts`):
 * - `name` (required, non-empty string, unique in the response; later duplicates are skipped);
 * - `slot`, `serial`, `product`, `baseMac`, `soc`, `notes`, `lastSeenAt`, `mode` (optional; missing or of the wrong type
 *   they become `null`, and `mode` becomes `unknown`);
 * - `chips` (optional array): each chip needs a non-empty `die`; `online` is true only when sent as `true`;
 * - `lease` (optional, `null` when free): needs a non-empty `holder`; `id` lets boardd tell two leases of one holder apart;
 * - `waiters` (optional array): each waiter needs a non-empty `holder`;
 * - holders are BoardLab holders (`docs/identity.md`): a module whose lab uses a form of its own converts them back
 *   before it reports them; any other holder is shown as it is and logged;
 * - `remote` (optional object): `peerId`, `peerLabel`, `remoteBoard`, `remoteSlot`, `connected`, `canReset`,
 *   `canFastboot` and `permissions` (`consoleRead`, `control`, `ramBoot`, `flash`, `steal`). Every flag the module does
 *   not send as `true` is `false`. `moduleId` and `source` are set by boardd.
 *
 * A board whose `name` is missing, or whose `chips`, `waiters`, `lease` or `remote` cannot be read, is skipped; a bad
 * chip or waiter is skipped on its own. Fields boardd does not know are passed through unchanged, except `token` and
 * `gateToken` in a lease or waiter, which boardd drops so that no lease token reaches the page.
 */

import { parseHolder } from '../../shared/holder.ts'
import type { Board, BoardMode, BoardRemote, BoardRemotePermissions, Chip, Lease, LeaseStatus, Waiter } from '../../shared/types.ts'

export interface ExternalBoardsSnapshot {
  boards: Board[]
  /** One line per skipped board, chip or waiter, and per holder that is not a BoardLab holder, saying which and why. */
  skipped: string[]
}

type Fields = Record<string, unknown>

const MODES: readonly BoardMode[] = ['unknown', 'normal', 'resetting', 'fastboot']
const LEASE_STATUSES: readonly LeaseStatus[] = ['held', 'released', 'stolen']

function record(value: unknown): Fields | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function int(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function label(input: Fields): string {
  return typeof input.name === 'string' && input.name ? JSON.stringify(input.name) : 'without a name'
}

function parseChip(value: unknown, board: string): Chip | null {
  const input = record(value)
  const die = text(input?.die)
  if (!input || !die) return null
  const baud = typeof input.baud === 'number' && Number.isFinite(input.baud) && input.baud > 0 ? input.baud : 115200
  return {
    ...input,
    board,
    die,
    serialPath: str(input.serialPath),
    baud,
    alias: str(input.alias),
    downloadUsbPath: str(input.downloadUsbPath),
    usbId: str(input.usbId),
    lastSeenAt: str(input.lastSeenAt),
    online: input.online === true,
    gateError: str(input.gateError),
  }
}

/** The entry without the fields that must never leave boardd, even when a module sends them by mistake. */
function withoutSecrets(input: Fields): Fields {
  const { token: _, gateToken: __, ...rest } = input
  return rest
}

function parseWaiter(value: unknown, board: string): Waiter | null {
  const input = record(value)
  const holder = text(input?.holder)
  if (!input || !holder) return null
  return { ...withoutSecrets(input), id: str(input.id) ?? '', board, holder, purpose: str(input.purpose) ?? '', queuedAt: str(input.queuedAt) ?? '' }
}

function parseLease(input: Fields, board: string): Lease | null {
  const holder = text(input.holder)
  if (!holder) return null
  return {
    ...withoutSecrets(input),
    id: str(input.id) ?? '',
    board,
    holder,
    purpose: str(input.purpose) ?? '',
    startedAt: str(input.startedAt) ?? '',
    status: LEASE_STATUSES.includes(input.status as LeaseStatus) ? input.status as LeaseStatus : 'held',
    endedAt: str(input.endedAt),
    endReason: str(input.endReason),
  }
}

function parsePermissions(value: unknown): BoardRemotePermissions {
  const input = record(value) ?? {}
  return {
    consoleRead: input.consoleRead === true,
    control: input.control === true,
    ramBoot: input.ramBoot === true,
    flash: input.flash === true,
    steal: input.steal === true,
  }
}

function parseRemote(input: Fields, board: string): BoardRemote {
  return {
    ...input,
    moduleId: str(input.moduleId) ?? '',
    peerId: str(input.peerId) ?? '',
    peerLabel: str(input.peerLabel) ?? '',
    remoteBoard: text(input.remoteBoard) ?? board,
    remoteSlot: int(input.remoteSlot),
    connected: input.connected === true,
    canReset: input.canReset === true,
    canFastboot: input.canFastboot === true,
    permissions: parsePermissions(input.permissions),
  }
}

/** A complete board, or the reason the entry is skipped; `skipped` collects chips and waiters dropped on their own. */
function readBoard(value: unknown, skipped: string[]): Board | string {
  const input = record(value)
  if (!input) return 'board entry is not an object'
  const name = text(input.name)
  if (!name) return `board ${label(input)}: name must be a non-empty string`
  if (input.chips !== undefined && input.chips !== null && !Array.isArray(input.chips)) return `board ${label(input)}: chips is not an array`
  if (input.waiters !== undefined && input.waiters !== null && !Array.isArray(input.waiters)) return `board ${label(input)}: waiters is not an array`
  const leaseInput = input.lease === undefined || input.lease === null ? null : record(input.lease)
  if (input.lease !== undefined && input.lease !== null && !leaseInput) return `board ${label(input)}: lease is not an object`
  const lease = leaseInput ? parseLease(leaseInput, name) : null
  if (leaseInput && !lease) return `board ${label(input)}: lease has no holder`
  const remoteInput = input.remote === undefined || input.remote === null ? {} : record(input.remote)
  if (!remoteInput) return `board ${label(input)}: remote is not an object`

  const chips: Chip[] = []
  const dies = new Set<string>()
  for (const [index, item] of ((input.chips ?? []) as unknown[]).entries()) {
    const chip = parseChip(item, name)
    if (!chip) skipped.push(`board ${label(input)}: chip ${index} skipped, die must be a non-empty string`)
    else if (dies.has(chip.die)) skipped.push(`board ${label(input)}: chip ${index} skipped, die ${JSON.stringify(chip.die)} repeated`)
    else {
      dies.add(chip.die)
      chips.push(chip)
    }
  }
  const waiters: Waiter[] = []
  for (const [index, item] of ((input.waiters ?? []) as unknown[]).entries()) {
    const waiter = parseWaiter(item, name)
    if (waiter) waiters.push(waiter)
    else skipped.push(`board ${label(input)}: waiter ${index} skipped, holder must be a non-empty string`)
  }
  // Kept as sent, but the page cannot tell whose it is: a module whose lab uses holders of its own converts them back.
  for (const holder of [lease?.holder, ...waiters.map(waiter => waiter.holder)]) {
    if (holder && !parseHolder(holder) && !parseHolder(holder, { remote: true })) {
      skipped.push(`board ${label(input)}: holder ${JSON.stringify(holder)} is not a BoardLab holder, shown as it is`)
    }
  }

  return {
    ...input,
    name,
    slot: int(input.slot),
    serial: str(input.serial),
    product: str(input.product),
    baseMac: str(input.baseMac),
    soc: str(input.soc),
    notes: str(input.notes),
    source: 'remote',
    mode: MODES.includes(input.mode as BoardMode) ? input.mode as BoardMode : 'unknown',
    chips,
    lease,
    waiters,
    lastSeenAt: str(input.lastSeenAt),
    remote: parseRemote(remoteInput, name),
  }
}

/** One board entry as a complete `Board`, or `null` when it cannot be used. */
export function parseExternalBoard(value: unknown): Board | null {
  const board = readBoard(value, [])
  return typeof board === 'string' ? null : board
}

/** The usable boards of a `GET /boards` response, or `null` when the response itself is not a board list. */
export function parseExternalBoards(value: unknown): ExternalBoardsSnapshot | null {
  const input = record(value)
  if (!input || !Array.isArray(input.boards)) return null
  const boards: Board[] = []
  const skipped: string[] = []
  const names = new Set<string>()
  for (const item of input.boards) {
    const parts: string[] = []
    const board = readBoard(item, parts)
    if (typeof board === 'string') skipped.push(board)
    else if (names.has(board.name)) skipped.push(`board ${JSON.stringify(board.name)}: repeated name, the first entry is kept`)
    else {
      names.add(board.name)
      boards.push(board)
      skipped.push(...parts)
    }
  }
  return { boards, skipped }
}
