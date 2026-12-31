/** boards CLI. Talks to boardd over its Unix socket; `boards serve` runs boardd itself. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { BoardsApiError, BoardsClient, DEFAULT_PORT, defaultStateDir, socketPathFor } from '../shared/client.ts'
import type { Scan, State } from '../shared/types.ts'
import { actorText, cliHolder, leaseText, TokenStore } from './holder.ts'

const USAGE = `用法：boards <命令> [参数] [--json] [--as <持有人>]

  list                                 板子、芯片、槽位和锁
  show <board>                         详情、最近的操作和锁记录
  lock <board> --for <用途> [--wait]    锁没有时间限制；--wait 排队直到拿到
  queue <board> --for <用途>            加入排队，先到先得；轮到你时自动拿到锁
  unqueue <board> | unlock <board>
  steal <board> --reason <原因>         仅限人
  reset <board> | fastboot <board>     需要持有锁
  fastboot <board>[.<die>] status      查询 fastboot 下载口设备是否就绪（本地/远端通用）
  fastboot <board>[.<die>] getvar <变量> | erase <分区> | reboot [bootloader]
  console <board>[.<die>]              只读串口输出（Ctrl-C 退出）
  send <board>[.<die>] <text> [--wait <正则>] [--timeout 10s] [--raw]
  log <board>[.<die>] [--lines 200]
  stage <board>[.<die>] <固件名>       往内存加载模块提供的固件，例如 minor-board-info
  boot <board>[.<die>] <固件名|文件>... 按顺序把 FSBL、U-Boot/OpenSBI、内核加载到内存启动，不写板子；
                                       只改内核时：boot <board> fsbl u-boot-opensbi <Image.itb>
  flash <board>[.<die>] <分区> <文件> [--reboot]   使用 fastboot 刷写分区（本地/远端通用）
  scan [--boards a,b] [--slots 0,1] [--yes]
  proposals [apply|reject] [<id>...|--all] [--name <板名>]   只能复位的槽位上的新板子要用 --name 起名
  slot set <n> --module <模块ID> [--label <名称>] [--config k=v ...] [--config-file k=<文件|-> ...]
               [--reset-script <文件|->] [--fastboot-script <文件>]
  slot remove <n>
  firmware                             列出已启用模块提供的固件
  module list | sources | market [--refresh]
  module link <目录> | import <目录|.tgz> | install <id> --source <源> [--version <版本>]
  module reload <id> | uninstall <id>
  updates [--check]                    查看 BoardLab 与模块可用更新
  upgrade [--channel stable|preview]   在全部无锁时升级 BoardLab
  mcp [--as <持有人>] [--state-dir <dir>]   启动 MCP stdio 服务（供 Agent 接入）
  mcp config [--port ${DEFAULT_PORT}] [--base-path <路径>]   打印 MCP 客户端接入配置（stdio 与 HTTP）；
                                       boardd 带 --origin 或 --base-path 启动时，HTTP 的 /mcp 需要 BOARDS_MCP_TOKEN
  requests                             列出待回答的模块请求
  requests answer <id> [回答] [--choice <序号|选项>]   回答一条模块请求（仅限人）
  requests cancel <id>                 取消一条模块请求（仅限人）
  remove <board> | export
  serve [--port ${DEFAULT_PORT}] [--host <额外监听地址,…>] [--origin <安全来源>] [--base-path <路径>] [--state-dir <dir>] [--frontend <模块 ID>]

持有人默认是 user:$USER；agent 用 --as agent:<客户端>/<会话>（主人默认是 $USER，例如 --as agent:codex/s1）
或环境变量 BOARDS_HOLDER。旧写法 claude:<会话> 等同于 agent:$USER:claude/<会话>。`

interface Args { positional: string[], flags: Map<string, string | true>, multi: Map<string, string[]> }

export function parseArgs(argv: string[]): Args {
  const positional: string[] = []
  const flags = new Map<string, string | true>()
  const multi = new Map<string, string[]>()
  const booleans = new Set(['json', 'wait', 'yes', 'raw', 'all', 'confirm', 'help', 'reboot', 'check', 'refresh'])
  const pushMulti = (name: string, value: string) => {
    const list = multi.get(name) ?? []
    list.push(value)
    multi.set(name, list)
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]
    // `lock --wait` is a switch; `send --wait <pattern>` takes the pattern.
    const isSwitch = booleans.has(name) && !(name === 'wait' && positional[0] === 'send')
    if (inline !== undefined) { flags.set(name, inline); pushMulti(name, inline) }
    else if (isSwitch || i + 1 >= argv.length) flags.set(name, true)
    else { const val = argv[++i]!; flags.set(name, val); pushMulti(name, val) }
  }
  return { positional, flags, multi }
}

export function parseDuration(text: string): number {
  const match = text.match(/^(\d+)(s|m|h)?$/)
  if (!match) throw new Error(`时长格式不对：${text}（例如 30m、2h、90s）`)
  return Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(match[2] ?? 'm') as 's' | 'm' | 'h']
}

const splitTarget = (target: string) => { const [board, die] = target.split('.', 2) as [string, string | undefined]; return { board, die } }

/** While the lock is held only this token gets input past the board's console input gate. */
function gateHint(gateToken: string | null) {
  if (gateToken) console.log(`直接连接串口守护进程输入时带上令牌 ${gateToken}；不带令牌只能看输出`)
}

function printState(state: State, you: string) {
  for (const board of state.boards) {
    const place = board.remote
      ? `[远端 ${board.remote.peerLabel}${board.remote.remoteSlot !== null ? ` 槽位${board.remote.remoteSlot}` : ''}]`
      : board.slot === null ? '  -' : `[${board.slot}]`
    console.log(`${place} ${board.name}  ${board.product ?? '型号未知'}  ${leaseText(board, you)}`)
    for (const chip of board.chips) {
      if (board.remote) { console.log(`      ${chip.die}: 远端串口（${chip.online ? '在线' : '离线'}）  下载口 ${chip.downloadUsbPath ?? '-'}`); continue }
      console.log(`      ${chip.die}: 串口 ${chip.serialPath ?? '-'}${chip.alias ? `（${chip.alias}${chip.online ? '' : '，未绑定设备'}）` : ''}  下载口 ${chip.downloadUsbPath ?? '-'}${chip.usbId ? ` (${chip.usbId})` : ''}`)
    }
  }
  const empty = state.slots.filter(slot => !state.boards.some(board => board.slot === slot.slot))
  for (const slot of empty) console.log(`[${slot.slot}] （空槽位）`)
  if (state.proposals.length) console.log(`\n${state.proposals.length} 条扫描改动建议待确认：boards proposals`)
}

function printScan(scan: Scan) {
  console.log(`扫描 ${scan.id.slice(0, 8)}：${scan.status}${scan.message ? `（${scan.message}）` : ''}`)
  for (const row of scan.result) {
    console.log(`  槽位 ${row.slot} ${row.board ?? '（未登记）'}`)
    for (const chip of row.chips) console.log(`    ${chip.die}${chip.pending ? '（待人确认）' : ''}: 串口 ${chip.serialPath ?? '-'}  下载口 ${chip.downloadUsbPath ?? '-'}  型号 ${chip.product ?? '未知'}`)
    for (const flag of row.flags) console.log(`    ! ${flag}`)
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`${question} [y/N] `)
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

function streamConsole(client: BoardsClient, board: string, die?: string): Promise<void> {
  const path = `/api/console?board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: client.socketPath, path, headers: client.holder ? { 'x-boards-holder': client.holder } : {} }, response => {
      if (response.statusCode !== 200) {
        let text = ''
        response.on('data', chunk => { text += chunk })
        response.on('end', () => reject(new Error(JSON.parse(text).error ?? text)))
        return
      }
      let buffer = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index); buffer = buffer.slice(index + 2)
          const event = block.match(/^event: (.*)$/m)?.[1]
          const data = block.match(/^data: (.*)$/m)?.[1]
          if (!data) continue
          const value = JSON.parse(data)
          if (event === 'history') process.stdout.write((value as string[]).join('\n') + '\n')
          else if (event === 'output') process.stdout.write(value)
          else if (event === 'closed') process.stdout.write(`\n[串口关闭：${value}]\n`)
        }
      })
      response.on('end', resolve)
    })
    req.on('error', reject)
    process.once('SIGINT', () => { req.destroy(); resolve() })
    req.end()
  })
}

/** What `boards serve` prints once boardd listens: the page on every listener, below the base path. */
export function serveBanner(hosts: string[], port: number, basePath: string, socketPath: string, uiBuilt: boolean): string {
  return `boardd 已启动：${hosts.map(host => `http://${host}:${port}${basePath}/`).join('  ')}  socket ${socketPath}${uiBuilt ? '' : '（网页未构建）'}`
}

/** The `boards serve` flags as `startBoardd` options. */
export function serveOptions(flags: Args['flags'], stateDir: string, uiDir: string | null) {
  const flag = (name: string) => { const value = flags.get(name); return typeof value === 'string' ? value : undefined }
  const hosts = (flag('host') ?? process.env.BOARDS_HOSTS)?.split(',').map(host => host.trim()).filter(Boolean)
  return { stateDir, port: flag('port') ? Number(flag('port')) : undefined, hosts, origin: flag('origin'), basePath: flag('base-path'), uiDir, frontend: flag('frontend') }
}

export async function main(argv: string[]) {
  const { positional, flags, multi } = parseArgs(argv)
  const [command, ...rest] = positional
  const json = flags.has('json')
  const flag = (name: string) => { const value = flags.get(name); return typeof value === 'string' ? value : undefined }
  const out = (value: unknown, text: () => void) => json ? console.log(JSON.stringify(value, null, 2)) : text()
  if (!command || flags.has('help') || command === 'help') return console.log(USAGE)

  const stateDir = resolve(flag('state-dir') ?? defaultStateDir())
  if (command === 'serve') {
    const { startBoardd } = await import('../server/main.ts')
    const here = dirname(fileURLToPath(import.meta.url))
    const builtinDirs: Record<string, { name: string, dirs: string[] }> = {
      'modern': { name: 'Modern', dirs: [join(here, 'builtin/modern/ui'), join(here, '../../dist/builtin/modern/ui')] },
      'simple-ui': { name: 'SimpleUI', dirs: [join(here, 'builtin/simple-ui/ui'), join(here, '../../dist/builtin/simple-ui/ui')] },
    }
    const builtins = Object.entries(builtinDirs).flatMap(([id, builtin]) => {
      const uiDir = builtin.dirs.find(dir => existsSync(join(dir, 'index.html')))
      return uiDir ? [{ id, name: builtin.name, uiDir }] : []
    })
    // Private release: Modern is the default frontend; `--frontend` picks a built-in one (`modern`, `simple-ui`) or a
    // module's workbench (then SimpleUI stays as its fallback and the root redirects to the module). Both bundled pages
    // are offered so settings can switch between them, and the saved choice overrides `--frontend` until unavailable.
    const requested = flag('frontend') ?? 'modern'
    const uiDir = builtins.find(item => item.id === 'simple-ui')?.uiDir ?? builtins[0]?.uiDir
      ?? [join(here, 'ui'), join(here, '../../dist/ui')].find(dir => existsSync(join(dir, 'index.html'))) ?? null
    const boardd = await startBoardd({ ...serveOptions(flags, stateDir, uiDir), frontend: requested, builtins })
    const { normalizeBasePath } = await import('../server/http.ts')
    console.log(serveBanner(boardd.hosts, boardd.port, normalizeBasePath(flag('base-path')), socketPathFor(stateDir), Boolean(uiDir)))
    const stop = async () => { await boardd.close(); process.exit(0) }
    process.on('SIGINT', stop); process.on('SIGTERM', stop)
    return
  }
  if (command === 'mcp') {
    if (rest[0] === 'config') {
      const port = flag('port') ? Number(flag('port')) : DEFAULT_PORT
      const { normalizeBasePath } = await import('../server/http.ts')
      const basePath = normalizeBasePath(flag('base-path'))
      const givenStateDir = flag('state-dir')
      const givenHolder = flag('as')
      const stdioArgs = ['mcp']
      if (givenStateDir) stdioArgs.push('--state-dir', resolve(givenStateDir))
      if (givenHolder) stdioArgs.push('--as', givenHolder)
      const snippet = {
        stdio: {
          mcpServers: {
            boardlab: {
              type: 'stdio',
              command: 'boards',
              args: stdioArgs,
            },
          },
        },
        streamableHttp: {
          mcpServers: {
            boardlab: {
              type: 'http',
              url: `http://127.0.0.1:${port}${basePath}/mcp`,
              ...(givenHolder ? { headers: { 'X-Boards-Holder': givenHolder } } : {}),
            },
          },
        },
      }
      console.log(JSON.stringify(snippet, null, 2))
      if (basePath) console.error('注意：在反向代理后，HTTP 的 /mcp 需要 boardd 配置 BOARDS_MCP_TOKEN，客户端要带上 Authorization: Bearer <token>；本机的 Agent 请用 stdio。')
      return
    }
    const { resolveStdioHolder } = await import('../server/mcp/identity.ts')
    const { holder: mcpHolder, warning } = resolveStdioHolder(flag('as'), process.env)
    if (warning) console.error(warning)
    const { runMcpStdio } = await import('../server/mcp/stdio.ts')
    await runMcpStdio({ socketPath: socketPathFor(stateDir), holder: mcpHolder })
    return
  }

  const holder = cliHolder(flag('as'), process.env)
  const client = new BoardsClient(socketPathFor(stateDir), holder)
  const tokens = new TokenStore(join(stateDir, 'cli-tokens.json'))
  const target = rest[0] ? splitTarget(rest[0]) : null
  const need = () => { if (!target) throw new Error('缺少板名'); return target }
  const token = () => tokens.get(holder, need().board)

  switch (command) {
    case 'list': { const state = await client.state(); return out(state, () => printState(state, holder)) }
    case 'show': {
      const detail = await client.board(need().board)
      return out(detail, () => {
        printState({ boards: [detail.board], slots: [], proposals: [], now: new Date().toISOString() } as unknown as State, holder)
        if (detail.board.notes) console.log(`\n备注：\n${detail.board.notes}`)
        console.log('\n最近操作：')
        for (const action of detail.actions.slice(0, 15)) console.log(`  ${action.at}  ${actorText(action.actor, holder)}  ${action.kind}${action.detail ? ` ${action.detail}` : ''}${action.ok ? '' : `  失败：${action.message}`}`)
      })
    }
    case 'lock': {
      const purpose = flag('for')
      if (!purpose) throw new Error('请用 --for 写明用途')
      if (flags.has('wait') && !json) console.error(`排队等待 ${need().board} …`)
      const abort = new AbortController()
      process.once('SIGINT', () => abort.abort())
      const result = await client.lock(need().board, purpose, flags.has('wait') ? 'wait' : 'none', abort.signal)
      tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(`已拿到 ${need().board} 的锁，用完请 boards unlock ${need().board}`); gateHint(result.gateToken) })
    }
    case 'queue': {
      const purpose = flag('for')
      if (!purpose) throw new Error('请用 --for 写明用途')
      const result = await client.lock(need().board, purpose, 'join')
      if (result.token) tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(result.lease ? `${need().board} 空闲，已直接拿到锁` : `已排队，第 ${result.queued!.position} 位；轮到你时自动拿到锁，再运行 boards lock 取凭证`); gateHint(result.gateToken) })
    }
    case 'unqueue': await client.unqueue(need().board); return out({ ok: true }, () => console.log(`已退出 ${need().board} 的排队`))
    case 'unlock': {
      await client.unlock(need().board, token())
      tokens.set(holder, need().board, null)
      return out({ ok: true }, () => console.log(`已释放 ${need().board}`))
    }
    case 'steal': {
      const reason = flag('reason')
      if (!reason) throw new Error('抢锁要用 --reason 写明原因')
      const result = await client.steal(need().board, reason)
      tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(`已抢到 ${need().board} 的锁`); gateHint(result.gateToken) })
    }
    case 'reset': await client.reset(need().board, token()); return out({ ok: true }, () => console.log(`${need().board} 已复位`))
    case 'fastboot': {
      const sub = rest[1]
      if (!sub) {
        await client.fastboot(need().board, token())
        return out({ ok: true }, () => console.log(`${need().board} 已进入 fastboot`))
      }
      if (sub === 'status') {
        const status = await client.fastbootStatus(need().board, need().die)
        return out(status, () => console.log(
          `${status.board}.${status.die} fastboot ${status.present ? '已就绪' : '未检测到'}  下载口 ${status.usbPath ?? '-'}${status.usbId ? ` (${status.usbId})` : ''}${status.product ? `  ${status.product}` : ''}`,
        ))
      }
      if (sub === 'getvar' || sub === 'erase' || sub === 'reboot') {
        const arg = rest[2]
        if ((sub === 'getvar' || sub === 'erase') && !arg) throw new Error(`fastboot ${sub} 需要提供参数`)
        const result = await client.fastbootCommand(need().board, sub, { die: need().die, arg, token: token() })
        return out(result, () => console.log(result.output || `${need().board} fastboot ${sub} 完成`))
      }
      throw new Error(`未知 fastboot 子命令：${sub}（支持 status / getvar / erase / reboot）`)
    }
    case 'flash': {
      const partition = rest[1]
      const rawFile = rest[2]
      if (!partition || !rawFile) throw new Error('用法：boards flash <board>[.<die>] <分区> <镜像文件> [--reboot]')
      const file = /^[a-z0-9][a-z0-9-]*$/.test(rawFile) ? rawFile : resolve(rawFile)
      const result = await client.flash(need().board, partition, file, { die: need().die, reboot: flags.has('reboot'), token: token() })
      return out(result, () => console.log(result.output || `${need().board} 刷写 ${partition} 完成`))
    }
    case 'console': return streamConsole(client, need().board, need().die)
    case 'send': {
      const text = rest[1]
      if (text === undefined) throw new Error('缺少要发送的内容')
      const result = await client.send(need().board, {
        die: need().die, text, newline: !flags.has('raw'), wait: flag('wait'), timeoutMs: flag('timeout') ? parseDuration(flag('timeout')!) : undefined, token: token(),
      })
      out(result, () => process.stdout.write(result.output + (result.output.endsWith('\n') ? '' : '\n')))
      if (flag('wait') && !result.matched) process.exitCode = 2
      return
    }
    case 'log': { const result = await client.log(need().board, need().die, Number(flag('lines') ?? 200)); return out(result, () => console.log(result.lines.join('\n'))) }
    case 'stage': {
      if (!rest[1]) throw new Error('缺少固件名，例如 minor-board-info')
      const result = await client.stage(need().board, rest[1], need().die, token())
      return out(result, () => console.log(result.output))
    }
    case 'boot': {
      const files = rest.slice(1)
      if (!files.length) throw new Error('缺少启动文件，例如 boards boot com260 fsbl u-boot-opensbi Image.itb')
      // Bare names like fsbl resolve to module-provided firmware; anything with a dot or slash is a file here.
      const result = await client.boot(need().board, files.map(file => /^[a-z0-9][a-z0-9-]*$/.test(file) ? file : resolve(file)), need().die, token())
      return out(result, () => console.log(result.output))
    }
    case 'scan': {
      const list = (name: string) => flag(name)?.split(',').map(item => item.trim()).filter(Boolean)
      const scope = { boards: list('boards'), slots: list('slots')?.map(Number) }
      if (!flags.has('yes') && !(await confirm(`扫描会逐个按 fastboot、往内存加载诊断镜像并复位${scope.boards ? ` ${scope.boards.join(', ')}` : scope.slots ? `槽位 ${scope.slots.join(', ')}` : '所有槽位'}。继续？`))) {
        throw new Error('扫描需要确认（交互确认或 --yes）')
      }
      let scan = await client.scan({ ...scope, confirmed: true })
      let shown = 0
      while (scan.status === 'running') {
        await new Promise(done => setTimeout(done, 1000))
        scan = await client.scanStatus(scan.id)
        if (!json) for (const step of scan.steps.slice(shown)) console.error(`  ${step.slot === null ? '' : `[${step.slot}] `}${step.summary}`)
        shown = scan.steps.length
      }
      out(scan, () => printScan(scan))
      if (scan.status !== 'done') process.exitCode = 1
      return
    }
    case 'proposals': {
      const state = await client.state()
      const decision = rest[0]
      if (decision !== 'apply' && decision !== 'reject') {
        return out(state.proposals, () => state.proposals.length
          ? state.proposals.forEach(item => console.log(`${item.id.slice(0, 8)}  [${item.slot}] ${item.summary}`))
          : console.log('没有待确认的改动建议'))
      }
      const ids = flags.has('all') ? state.proposals.map(item => item.id) : rest.slice(1).map(prefix => {
        const found = state.proposals.filter(item => item.id.startsWith(prefix))
        if (found.length !== 1) throw new Error(`找不到唯一的建议：${prefix}`)
        return found[0]!.id
      })
      const name = flag('name')
      if (name && ids.length !== 1) throw new Error('--name 只能配一条建议')
      await client.resolveProposals(ids, decision, name ? { [ids[0]!]: name } : undefined)
      return out({ ok: true }, () => console.log(`已${decision === 'apply' ? '应用' : '拒绝'} ${ids.length} 条建议`))
    }
    case 'slot': {
      const sub = rest[0]
      const slot = Number(rest[1])
      if ((sub !== 'set' && sub !== 'remove') || !Number.isInteger(slot)) {
        throw new Error('slot 子命令：set <n> --module <模块ID> [--config k=v] [--config-file k=<文件>]、remove <n>')
      }
      if (sub === 'remove') { await client.removeSlot(slot); return out({ ok: true }, () => console.log(`已删除槽位 ${slot}`)) }
      const moduleId = flag('module')
      if (!moduleId) throw new Error('请用 --module 指定控制模块 ID')
      const config: Record<string, string> = {}
      const readContent = (path: string) => readFileSync(path === '-' ? 0 : path, 'utf8')
      for (const item of multi.get('config') ?? []) {
        const eq = item.indexOf('=')
        if (eq <= 0) throw new Error(`--config 格式应为 key=value：${item}`)
        config[item.slice(0, eq)] = item.slice(eq + 1)
      }
      for (const item of multi.get('config-file') ?? []) {
        const eq = item.indexOf('=')
        if (eq <= 0) throw new Error(`--config-file 格式应为 key=path：${item}`)
        config[item.slice(0, eq)] = readContent(item.slice(eq + 1))
      }
      const resetScriptPath = flag('reset-script')
      if (resetScriptPath) config.resetScript = readContent(resetScriptPath)
      const fastbootScriptPath = flag('fastboot-script')
      if (fastbootScriptPath) config.fastbootScript = readContent(fastbootScriptPath)
      const saved = await client.saveSlot({ slot, module: moduleId, label: flag('label') ?? null, config })
      return out(saved, () => console.log(`已保存槽位 ${slot}${saved.canFastboot ? '' : '（只能复位）'}`))
    }
    case 'firmware': {
      const { firmware } = await client.state()
      return out(firmware, () => console.log(firmware.map(item => `${item.soc}\t${item.purpose}\t${item.path}\t${item.sha256.slice(0, 16)}…${item.note ? `\t${item.note}` : ''}`).join('\n') || '没有已启用模块提供的固件'))
    }
    case 'module': {
      const sub = rest[0]
      if (sub === 'list') {
        const res = await client.modules()
        return out(res, () => {
          if (!res.modules.length) return console.log('没有已安装模块。')
          for (const m of res.modules) {
            const status = !m.enabled ? '已关闭' : m.running ? `运行中 (PID ${m.pid})` : m.status === 'error' ? '运行异常' : '启动中'
            const src = m.installKind === 'local-link' ? '本地链接' : m.installKind === 'local-copy' ? '本地导入' : (m.sourceName ?? '本地')
            console.log(`${m.manifest.id.padEnd(26)} v${(m.installedVersion ?? m.manifest.version).padEnd(8)} ${status.padEnd(16)} [${src}]`)
            if (m.status === 'error' && m.error) console.log(`    ${m.error}`)
          }
        })
      }
      if (sub === 'sources') {
        const res = await client.moduleSources()
        return out(res, () => {
          for (const s of res.sources) {
            console.log(`${s.id.padEnd(16)} ${(s.builtin ? '[内置]' : '[自定义]').padEnd(8)} ${(s.enabled ? '启用' : '禁用').padEnd(6)} ${s.name}  ${s.url}`)
          }
        })
      }
      if (sub === 'market') {
        const res = await client.moduleMarket(flags.has('refresh'))
        return out(res, () => {
          if (!res.modules.length) return console.log('模块市场暂无可用模块。')
          for (const m of res.modules) {
            const srcs = m.sources.map(s => `${s.sourceId}@${s.latestVersion}`).join(', ')
            console.log(`${m.id.padEnd(26)} v${m.latestVersion.padEnd(8)} ${m.category.padEnd(10)} 源: ${srcs}${m.installed ? ` [已装 v${m.installed.version}]` : ''}`)
          }
        })
      }
      if (sub === 'link' || sub === 'import') {
        const targetPath = rest[1]
        if (!targetPath) throw new Error(`用法：boards module ${sub} <本地路径>`)
        const mod = await client.installModule({ localPath: resolve(targetPath), mode: sub === 'link' ? 'link' : 'copy' })
        return out(mod, () => console.log(`已${sub === 'link' ? '链接挂载' : '本地导入'}模块 ${mod.manifest.id}@${mod.manifest.version}`))
      }
      if (sub === 'install') {
        const id = rest[1]
        const sourceId = flag('source')
        if (!id || !sourceId) throw new Error('用法：boards module install <id> --source <sourceId> [--version <version>]')
        const mod = await client.installModule({ id, sourceId, version: flag('version') })
        return out(mod, () => console.log(`已从 ${sourceId} 安装 ${mod.manifest.id}@${mod.installedVersion ?? mod.manifest.version}`))
      }
      if (sub === 'reload') {
        const id = rest[1]
        if (!id) throw new Error('用法：boards module reload <id>')
        const mod = await client.reloadModule(id)
        return out(mod, () => console.log(`已重载模块 ${mod.manifest.id}@${mod.manifest.version}`))
      }
      if (sub === 'uninstall') {
        const id = rest[1]
        if (!id) throw new Error('用法：boards module uninstall <id>')
        await client.uninstallModule(id)
        return out({ ok: true }, () => console.log(`已卸载模块 ${id}`))
      }
      throw new Error('用法：boards module list | sources | market [--refresh] | link <目录> | import <路径> | install <id> --source <源> | reload <id> | uninstall <id>')
    }
    case 'updates': {
      const summary = flags.has('check') ? await client.checkUpdates(true) : await client.updates()
      return out(summary, () => {
        const b = summary.boardlab
        console.log(`BoardLab (${b.channel}): 当前 ${b.currentTag ?? `${b.currentVersion}${b.currentCommit ? ` (${b.currentCommit})` : ''}`}，状态 ${b.status}${b.latestVersion ? `，最新 ${b.latestVersion}` : ''}${b.ignored ? '（已忽略）' : ''}`)
        if (!summary.modules.length) {
          console.log('模块：全部已是最新版本')
        } else {
          for (const m of summary.modules) {
            console.log(`模块 ${m.id} (${m.name}): v${m.currentVersion} -> v${m.latestVersion}（${m.sourceName}）${m.ignored ? ' [已忽略]' : ''}`)
          }
        }
      })
    }
    case 'upgrade': {
      const ch = flag('channel')
      if (ch && ch !== 'stable' && ch !== 'preview') throw new Error('--channel 必须是 stable 或 preview')
      const res = await client.upgradeBoardlab(ch as 'stable' | 'preview' | undefined)
      return out(res, () => console.log(res.message))
    }
    case 'requests': {
      const { runRequests } = await import('./requests.ts')
      return runRequests(client, rest, flag, json)
    }
    case 'remove': await client.removeBoard(need().board); return out({ ok: true }, () => console.log(`已移除 ${need().board}`))
    case 'export': return process.stdout.write(await client.exportToml())
    default: throw new Error(`未知命令：${command}\n\n${USAGE}`)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof BoardsApiError || error instanceof Error ? error.message : String(error))
    process.exit(error instanceof BoardsApiError && error.status === 423 ? 3 : 1)
  })
}
