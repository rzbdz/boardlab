/**
 * Translate mainline's state into the wire shapes the Modern frontend reads.
 *
 * This is an adapter, not a provider. It renames mainline's own data and invents nothing:
 *
 * - `modules` lists what boardd has loaded (`service.modules()`) and nothing else. The Modern bundle also gates the two
 *   view parts it carries itself on `state.modules` (`modern`: this frontend's appearance settings, `system`: the
 *   version section); those two ids are view parts of the page being served, so they are listed beside the modules.
 * - A module boardd has not installed contributes nothing: no entry in `modules`, no state part, no page, no endpoint.
 *   Optional capabilities mainline does not have answer 404 in `modern-compat.ts`, never an empty shape or a fake ok.
 * - Actions carry the titles mainline's own page gives them; board fields mainline has no value for stay null.
 */
import type { Action, Board, ModuleInfo, Slot, State } from '../shared/types.ts'
import { randomUUID } from 'node:crypto'
import type { BoardService } from './service.ts'

/** Titles mainline's own page gives its action kinds (`src/ui/features/history/historyFormat.ts`). */
export const ACTION_TITLES: Record<string, string> = {
  lock: '拿锁', unlock: '放锁', queue: '排队', unqueue: '退出排队', steal: '抢锁', reset: '复位',
  fastboot: '进入 fastboot', send: '串口输入', stage: '加载镜像', boot: '内存启动', flash: 'Fastboot 刷写',
  'fastboot-cmd': 'Fastboot 命令', scan: '开始扫描', 'scan-end': '扫描结束', 'scan-cancel': '取消扫描',
  'proposal-apply': '登记建议', 'proposal-reject': '忽略建议', 'ha-config': '配置 Home Assistant',
  'ha-test': '验证 Home Assistant', 'slots-confirm': '确认槽位', 'slots-sync': '同步槽位',
  'slot-save': '保存自定义槽位', 'slot-remove': '删除自定义槽位', add: '登记板子', remove: '移除板子',
  edit: '编辑板子', 'lab-config': '配置实验室', 'lab-test': '验证实验室', 'lab-sync': '同步实验室板子',
  'lab-add': '添加实验室板子', 'lab-remove': '移除实验室板子', 'module-config': '配置模块',
  'module-toggle': '切换模块', 'module-enable': '启用模块', 'module-disable': '禁用模块',
  'module-action': '执行模块动作', 'module-request-answer': '回答模块请求', 'module-request-cancel': '取消模块请求',
  'module-mcp': '模块 MCP 调用', 'module-install': '安装模块',
  'module-uninstall': '卸载模块', 'module-reload': '重载模块', 'module-file-upload': '替换模块文件',
  'module-file-restore': '恢复默认文件', 'module-source-save': '保存模块源', 'module-source-remove': '删除模块源',
  'module-source-sync': '同步模块源', 'module-sync-config': '配置模块定时同步', 'update-channel': '切换更新通道',
  'boardlab-upgrade': '升级 BoardLab', gate: '串口闸门', 'console-restore': '恢复串口',
}

/** The view parts compiled into the Modern bundle; `viewsFor` shows each only while its id is in `state.modules`. */
export const FRONTEND_VIEWS: Array<[string, string]> = [['modern', 'Modern'], ['system', '系统']]

/**
 * `GET /api/module-markets` pages: the Modern frontend's own module page part, served from its `ui` directory beside
 * `index.html`. Modules from boardd do not supply Modern page parts, so no module is listed here on their behalf.
 */
export const MODULE_PAGES = [{ id: 'modern', ui: 'views/modules.js' }]

/** The process's own identity for one boardd start, so a console or event stream can be told apart after a restart. */
export const BOOT_ID = randomUUID()

export function modernAction(action: Action): Action & { title: string, data: null } {
  return { ...action, title: ACTION_TITLES[action.kind] ?? action.kind, data: null }
}

type Runs = ReturnType<BoardService['runs']>

export function modernBoard(board: Board, runs: Runs = [], slots: Slot[] = []): Record<string, unknown> {
  const remote = board.remote ?? null
  const slot = !remote && board.slot !== null ? slots.find(item => item.slot === board.slot) : undefined
  // The same permissions mainline's own board page derives (src/ui/features/boards/boardState.ts getBoardRowMeta):
  // the Modern page shows an action only where mainline's page shows it.
  const canControl = !remote || (remote.connected && remote.permissions.control)
  const canReset = remote ? (remote.connected && remote.permissions.control && remote.canReset) : Boolean(slot?.canReset)
  const canFastboot = remote ? (remote.connected && remote.permissions.control && remote.canFastboot) : Boolean(slot?.canFastboot)
  const canSteal = !remote || (remote.connected && remote.permissions.control && remote.permissions.steal)
  const canConsole = board.chips.some(chip => chip.online) && (!remote || remote.connected)
  const canReadConsole = remote ? (canConsole && remote.permissions.consoleRead) : canConsole
  const backend = remote ? remote.moduleId : 'local'
  const slotRef = remote
    ? (remote.remoteSlot !== null ? `${remote.peerLabel}/s${remote.remoteSlot}` : `${remote.peerLabel}/${remote.remoteBoard}`)
    : board.slot !== null ? `slot:${board.slot}` : null
  const slotLabel = remote
    ? (remote.remoteSlot !== null ? `s${remote.remoteSlot}` : remote.remoteBoard)
    : board.slot !== null ? String(board.slot) : null
  const mine = runs.filter(run => run.target === board.name || run.target === `board:${board.name}`)
  const running = mine.find(run => run.status === 'running')
  const latest = mine[0]
  const kindOf = (contract: string) => contract.split('@')[0].split('.').pop() ?? contract
  const busy = running
    ? {
        id: running.id, kind: kindOf(running.contract), label: running.progress || running.method, by: running.holder,
        since: running.startedAt, line: running.progress, cancellable: true,
      }
    : null
  const run = latest
    ? {
        id: latest.id, boards: [board.name], kind: kindOf(latest.contract), label: latest.method, by: latest.holder,
        since: latest.startedAt, line: latest.progress, status: latest.status, message: latest.message,
        endedAt: latest.finishedAt,
      }
    : null
  return {
    name: board.name, slot: board.slot, slotRef, slotLabel, serial: board.serial, product: board.product,
    canControl, canReset, canFastboot, canSteal, canConsole: canReadConsole,
    baseMac: board.baseMac, soc: board.soc, notes: board.notes,
    source: board.source === 'remote' ? 'manual' : board.source,
    mode: board.mode === 'fastboot' ? 'download' : board.mode,
    chips: board.chips, lease: board.lease, stepping: null, waiters: board.waiters, busy, run,
    lastSeenAt: board.lastSeenAt, backend,
    lab: null, debug: null,
  }
}

function modernModules(service: BoardService): Array<{ id: string, title: string }> {
  let loaded: ModuleInfo[] = []
  try { loaded = service.modules() } catch { loaded = [] }
  const byId = new Map<string, string>()
  for (const [id, title] of FRONTEND_VIEWS) byId.set(id, title)
  for (const mod of loaded) {
    const id = mod.manifest.id
    byId.set(id, mod.manifest.ui?.title || mod.manifest.name || id)
  }
  return [...byId].map(([id, title]) => ({ id, title }))
}

export function modernState(service: BoardService, you: string): Record<string, unknown> {
  const base: State = service.state(you)
  let runs: Runs = []
  try { runs = service.runs(100) } catch { runs = [] }
  return {
    boards: base.boards.map(board => modernBoard(board, runs, base.slots)),
    proposals: base.proposals,
    modules: modernModules(service),
    you: base.you,
    now: base.now,
  }
}

export function modernDetail(service: BoardService, name: string): Record<string, unknown> {
  const detail = service.detail(name)
  let runs: Runs = []
  try { runs = service.runs(100) } catch { runs = [] }
  return {
    board: modernBoard(detail.board, runs, service.slots()),
    actions: detail.actions.map(modernAction),
    leases: detail.leases,
  }
}

export function modernHistory(service: BoardService, limit: number | undefined): Record<string, unknown> {
  const history = service.history(limit)
  return { actions: history.actions.map(modernAction), leases: history.leases }
}
