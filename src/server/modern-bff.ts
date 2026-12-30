/**
 * Answer the Modern frontend's HTTP contract from mainline data.
 *
 * The Modern build (bundled at `builtin/modern/ui`) speaks the better-boardlab wire shapes: boards carry a backend and
 * slot ref, labs carry their driver metadata, modules are `{id, title}` entries, actions carry a title, and a few
 * optional capabilities are answered with empty shapes. Everything here reads mainline's service and reshapes it; no
 * provider- or site-specific data is added.
 */
import type { Action, Board, LabSettings, ModuleInfo, State } from '../shared/types.ts'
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
  'module-action': '执行模块动作', 'module-mcp': '模块 MCP 调用', 'module-install': '安装模块',
  'module-uninstall': '卸载模块', 'module-reload': '重载模块', 'module-file-upload': '替换模块文件',
  'module-file-restore': '恢复默认文件', 'module-source-save': '保存模块源', 'module-source-remove': '删除模块源',
  'module-source-sync': '同步模块源', 'module-sync-config': '配置模块定时同步', 'update-channel': '切换更新通道',
  'boardlab-upgrade': '升级 BoardLab', gate: '串口闸门', 'console-restore': '恢复串口',
}

/** Modules whose page part ships with the Modern bundle, in the order the reference lists them. */
export const PAGE_MODULES: Array<[string, string]> = [
  ['modern', 'Modern'], ['system', '系统'], ['spacemit-dc-ca', '内部证书'], ['boardtoolset', '板子工具集'],
  ['k3-firmware', 'SpacemiT K3 固件'], ['nexus-images', 'Nexus 镜像市场'], ['human', '人工请求'],
  ['chat', '和 agent 对话'], ['feedback', '反馈'], ['alerts', '通知'], ['console-watch', '串口监控'],
  ['nyaterm', 'nyaterm 串口'], ['market', '模块市场'], ['sftp-images', '构建服务器镜像市场'], ['terminal', '终端'],
  ['boardlab', 'boardlab 主机'], ['clients', '客户端配置'], ['boardctrl', 'boardctrl 板卡主机'],
  ['tunnel', '主机上的命令'], ['login-disable', '串口免密登录'], ['jtag-debugger', 'JTAG 调试'],
]

/** Page parts that ship in `builtin/modern/ui/module-ui` and are listed by `GET /api/module-markets`. */
const UI_PAGES = [
  'spacemit-dc-ca', 'nexus-images', 'human', 'chat', 'feedback', 'alerts', 'console-watch', 'nyaterm', 'market',
  'terminal', 'clients', 'boardctrl', 'boardtoolset', 'jtag-debugger',
]

/** `GET /api/module-markets` pages: each part is resolved relative to the page's base URL. */
export const MODULE_PAGES = UI_PAGES.map(id => ({ id, ui: `module-ui/${id}/ui.js` }))

/** State fields of module page parts whose data mainline does not hold: empty shapes those parts can draw. */
const MODULE_STATE: Record<string, unknown> = {
  alerts: { recent: [] },
  human: { open: 0, items: [] },
  feedback: { open: 0, items: [] },
  chat: { sessions: [], agents: 0 },
  clients: { hub: { address: null, tunnel: 'boardlab', sshPort: null, port: 0, url: null }, release: null, machines: [] },
  'console-watch': { watchers: [] },
  boardtoolset: { tools: [], runs: [] },
  'nexus-images': {
    autocache: {
      configPath: '', configYaml: '', raw: null, problem: null, enabled: false,
      schedule: { time: '08:00', timezone: 'Asia/Shanghai' }, nextCheckAt: null,
      limits: { maxBytes: 0, minFreeBytes: 0, keep: 1 }, rules: [],
      cache: { root: '', used: 0, entries: 0, maxBytes: 0, minFreeBytes: 0, keep: 1, free: 0 },
      running: false, lastCheckDate: null, lastCheckAt: null, lastRun: null, configWarning: null,
    },
  },
}

const LAB_FIELDS = {
  url: { label: '地址', placeholder: null, required: true },
  username: { label: '用户名', placeholder: null, required: false },
  password: { label: '密码', placeholder: null, required: false },
  jump: { label: '跳板机', placeholder: null, required: false },
}

/** The process's own identity for one boardd start, so a console or event stream can be told apart after a restart. */
export const BOOT_ID = randomUUID()

export function modernAction(action: Action): Action & { title: string, data: null } {
  return { ...action, title: ACTION_TITLES[action.kind] ?? action.kind, data: null }
}

export function modernLab(lab: LabSettings): Record<string, unknown> {
  return {
    id: lab.id, kind: lab.kind, addedAs: null, module: null, busy: null, about: '', fields: LAB_FIELDS, values: {},
    canDiscover: true, canRebuild: false, canRediscover: false, canRemove: true, canListPorts: false, canRelay: false,
    hosts: [], discovery: null,
    enabled: lab.enabled, url: lab.url, username: lab.username, hasPassword: lab.hasPassword, jump: lab.jump,
    defaultJump: lab.defaultJump, devices: lab.devices,
    verifiedAt: lab.verifiedAt, verifyOk: lab.verifyOk, verifyMessage: lab.verifyMessage,
    syncedAt: lab.syncedAt, syncOk: lab.syncOk, syncMessage: lab.syncMessage,
  }
}

function modernBoardInLab(lab: NonNullable<Board['lab']>): Record<string, unknown> {
  return {
    id: lab.id, device: lab.device, online: lab.online, ip: lab.ip, stale: null, heldBy: null, leaseError: null,
    leaseLapsedAt: null, empty: false, slotGone: false, canRefresh: false, mediaBoot: null, sdks: [], progress: null,
    canFlashPackage: false, packages: null, canPlan: false, can: null, attention: null, attentionRequest: null,
    canConfirm: false, debug: null,
  }
}

type Runs = ReturnType<BoardService['runs']>

export function modernBoard(board: Board, runs: Runs = []): Record<string, unknown> {
  const lab = board.lab
  const remote = board.remote ?? null
  const backend = lab ? lab.id : remote ? remote.moduleId : 'local'
  const slotRef = lab
    ? `${lab.id}/${lab.device}`
    : remote
      ? (remote.remoteSlot !== null ? `${remote.peerLabel}/s${remote.remoteSlot}` : `${remote.peerLabel}/${remote.remoteBoard}`)
      : board.slot !== null ? `slot:${board.slot}` : null
  const slotLabel = lab
    ? lab.device
    : remote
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
    baseMac: board.baseMac, soc: board.soc, notes: board.notes,
    source: board.source === 'remote' ? 'manual' : board.source,
    mode: board.mode === 'fastboot' ? 'download' : board.mode,
    chips: board.chips, lease: board.lease, stepping: null, waiters: board.waiters, busy, run,
    lastSeenAt: board.lastSeenAt, backend,
    lab: lab ? modernBoardInLab(lab) : null, debug: null,
  }
}

function modernModules(service: BoardService): Array<{ id: string, title: string }> {
  const byId = new Map<string, string>()
  let loaded: ModuleInfo[] = []
  try { loaded = service.modules() } catch { loaded = [] }
  for (const mod of loaded) {
    const id = mod.manifest.id
    const fallback = PAGE_MODULES.find(([pageId]) => pageId === id)?.[1]
    byId.set(id, mod.manifest.name || fallback || id)
  }
  for (const [id, title] of PAGE_MODULES) if (!byId.has(id)) byId.set(id, title)
  return [...byId].map(([id, title]) => ({ id, title }))
}

export function modernState(service: BoardService, you: string): Record<string, unknown> {
  const base: State = service.state(you)
  let runs: Runs = []
  try { runs = service.runs(100) } catch { runs = [] }
  const modules = modernModules(service)
  const plugins = modules.map(item => {
    const mod = (() => { try { return service.module(item.id) } catch { return null } })()
    return {
      id: item.id, title: item.title, about: mod?.manifest.description ?? '', tags: [], inject: [], provide: [],
      status: mod ? (mod.enabled ? 'active' : 'stopped') : 'active', why: mod?.error ?? null,
    }
  })
  return {
    boards: base.boards.map(board => modernBoard(board, runs)),
    labs: base.labs.map(modernLab),
    firmware: base.firmware,
    proposals: base.proposals,
    modules,
    plugins,
    you: base.you,
    now: base.now,
    yields: [],
    attention: [],
    restored: null,
    markets: [],
    loadProblems: [],
    ...MODULE_STATE,
  }
}

export function modernDetail(service: BoardService, name: string): Record<string, unknown> {
  const detail = service.detail(name)
  let runs: Runs = []
  try { runs = service.runs(100) } catch { runs = [] }
  return {
    board: modernBoard(detail.board, runs),
    actions: detail.actions.map(modernAction),
    leases: detail.leases,
  }
}

export function modernHistory(service: BoardService, limit: number | undefined): Record<string, unknown> {
  const history = service.history(limit)
  return { actions: history.actions.map(modernAction), leases: history.leases }
}
