import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, request } from 'node:http'
import { createServer, type Server, type Socket as NetSocket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BoardsClient } from '../src/shared/client.ts'
import { parseArgs } from '../src/cli/main.ts'
import { openDatabase } from '../src/server/db.ts'
import { groupEntities, homeAssistant, type HaClient } from '../src/server/ha.ts'
import { adapterPortName, diffUsb, listSerialAdapters, type SerialAdapter, type UsbDevice } from '../src/server/hardware.ts'
import { serve } from '../src/server/http.ts'
import { encodeMessage, FrameDecoder, SerialMux, startAlias } from '../src/server/serial-mux.ts'
import { BoardService, type ServiceOptions } from '../src/server/service.ts'
import { Bench } from './fakes/bench.ts'

let dir: string
let services: BoardService[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boards-')); services = [] })
afterEach(() => {
  for (const s of services) s.modulesManager.stopAll()
  rmSync(dir, { recursive: true, force: true })
})

function track(svc: BoardService): BoardService {
  services.push(svc)
  return svc
}

/** Register an enabled firmware module providing `purpose` for `soc` under `dir/modules`. */
function shipFirmware(purpose: string, content: string, soc = 'k3') {
  const modId = `test-fw-${soc}-${purpose}`
  const modDir = join(dir, 'modules', modId)
  mkdirSync(modDir, { recursive: true })
  const file = join(modDir, `${purpose}.bin`)
  writeFileSync(file, content)
  // Firmware modules only serve files; their process may exit at once without affecting resolution.
  writeFileSync(join(modDir, 'manifest.json'), JSON.stringify({
    id: modId,
    name: `测试固件 (${purpose})`,
    category: 'firmware',
    version: '0.1.0',
    entry: `${process.execPath} -e 0`,
    contracts: ['lab.firmware@1'],
    ui: {
      title: '测试固件',
      files: [{ key: purpose, soc, label: purpose, defaultPath: `${purpose}.bin` }],
    },
  }))
  for (const s of services) s.modulesManager.scanAndLoad()
  return file
}

/** HA access is entered on the web page and slots come from discovery; tests seed both directly. */
function service(bench = new Bench([]), now?: () => number, sleep?: (ms: number) => Promise<void>) {
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const svc = track(new BoardService({ ...bench.options(db, { modulesDir: join(dir, 'modules') }), now, sleep }))
  db.prepare(`INSERT INTO settings(key, value) VALUES('ha.url', 'http://ha.test:8123'), ('ha.token', 'secret-token-value')`).run()
  svc.confirmSlots('user:troy', [0, 1].map(slot => ({ slot, resetEntity: `switch.ctrl_001_board_${slot}_reset`, fastbootEntity: `button.ctrl_001_board_${slot}_fastboot_mode` })))
  svc.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })
  return svc
}

describe('inventory', () => {
  it('starts empty: no boards until a scan or a person registers one', () => {
    const svc = new BoardService(new Bench([]).options(openDatabase(join(dir, 'empty.sqlite'))))
    expect(svc.state('user:troy')).toMatchObject({ boards: [], slots: [], ha: { url: null, hasToken: false } })
  })

  it('registers boards by hand and exports TOML', () => {
    const svc = service()
    expect(svc.board('com260')).toMatchObject({ slot: 1, product: 'k3_com260', soc: 'k3', source: 'manual' })
    expect(() => svc.addBoard('user:troy', { name: 'other', slot: 1 })).toThrow(/槽位 1 已有/)
    expect(svc.exportToml()).toContain('[boards.com260.die0]')
    svc.removeBoard('user:troy', 'com260')
    expect(svc.boards()).toEqual([])
  })

  it('only offers consoles on serial ports that have a device bound', async () => {
    const bench = new Bench([])
    bench.offline.add('com260')
    const svc = service(bench)
    expect(svc.board('com260').chips[0]!.online).toBe(false)
    await expect(svc.openConsole('com260')).rejects.toThrow(/没有绑定设备/)
    await svc.lock('com260', 'user:troy', '调试')
    await expect(svc.send('com260', { holder: 'user:troy' }, { text: 'x' })).rejects.toThrow(/没有绑定设备/)
  })
})

describe('leases', () => {
  it('lets only the holder operate and never expires a lock', async () => {
    let now = Date.parse('2026-10-28T10:00:00Z')
    const bench = new Bench([])
    const svc = service(bench, () => now)
    const agent = await svc.lock('com260', 'claude:s1', '看启动日志')
    await expect(svc.lock('com260', 'user:troy', 'x')).rejects.toThrow(/正被 claude:s1 使用/)
    await expect(svc.reset('com260', { holder: 'claude:s1' })).rejects.toThrow(/正被 claude:s1 使用/)
    await expect(svc.reset('com260', { holder: 'user:troy' })).rejects.toThrow(/正被/)
    await svc.reset('com260', { holder: 'claude:s1', token: agent.token })
    expect(bench.calls).toEqual(['switch.ctrl_001_board_1_reset'])
    now += 30 * 24 * 3_600_000
    expect(svc.board('com260').lease!.holder).toBe('claude:s1')
    // Asking again while holding re-issues the token; the old one stops working.
    const again = await svc.lock('com260', 'claude:s1', '看启动日志')
    expect(again.lease!.id).toBe(agent.lease!.id)
    expect(() => svc.authorize('com260', { holder: 'claude:s1', token: agent.token })).toThrow(/正被/)
    svc.authorize('com260', { holder: 'claude:s1', token: again.token })
  })

  it('queues people first come, first served and hands the lock over on release', async () => {
    const svc = service()
    const events: unknown[] = []
    svc.events.on('event', event => events.push(event))
    await svc.lock('com260', 'user:troy', '调试')
    expect(await svc.lock('com260', 'user:alice', '回归测试', { queue: 'join' })).toMatchObject({ lease: null, queued: { position: 1 } })
    expect(await svc.lock('com260', 'user:bob', '看日志', { queue: 'join' })).toMatchObject({ queued: { position: 2 } })
    // Joining twice keeps the original place.
    expect(await svc.lock('com260', 'user:alice', '回归测试', { queue: 'join' })).toMatchObject({ queued: { position: 1 } })
    await expect(svc.lock('com260', 'user:carol', '插队')).rejects.toThrow(/2 人排队/)
    expect(svc.board('com260').waiters.map(waiter => waiter.holder)).toEqual(['user:alice', 'user:bob'])

    svc.unlock('com260', { holder: 'user:troy' })
    expect(svc.board('com260').lease).toMatchObject({ holder: 'user:alice', purpose: '回归测试' })
    expect(events).toContainEqual({ type: 'lease-granted', board: 'com260', holder: 'user:alice' })
    // A free board with a queue still goes to the queue, not to whoever asks.
    svc.unlock('com260', { holder: 'user:alice' })
    expect(svc.board('com260').lease!.holder).toBe('user:bob')
    expect(svc.board('com260').waiters).toEqual([])
  })

  it('keeps the queue across a restart and lets people leave it', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    await svc.lock('com260', 'user:troy', '调试')
    await svc.lock('com260', 'user:alice', 'a', { queue: 'join' })
    await svc.lock('com260', 'user:bob', 'b', { queue: 'join' })
    const restarted = new BoardService(bench.options(openDatabase(join(dir, 'boards.sqlite'))))
    expect(restarted.board('com260').waiters.map(waiter => waiter.holder)).toEqual(['user:alice', 'user:bob'])
    restarted.unqueue('com260', 'user:alice')
    expect(() => restarted.unqueue('com260', 'user:alice')).toThrow(/没有在/)
    restarted.unlock('com260', { holder: 'user:troy' })
    expect(restarted.board('com260').lease!.holder).toBe('user:bob')
  })

  it('waits in the queue and leaves it when the waiting connection goes away', async () => {
    const svc = service()
    await svc.lock('com260', 'user:troy', '调试')
    const granted = svc.lock('com260', 'claude:a', '排队', { queue: 'wait' })
    const abort = new AbortController()
    const leaving = svc.lock('com260', 'claude:b', '排队', { queue: 'wait', signal: abort.signal })
    await new Promise(resolve => setTimeout(resolve, 5))
    abort.abort()
    await expect(leaving).rejects.toThrow(/停止排队/)
    expect(svc.board('com260').waiters.map(waiter => waiter.holder)).toEqual(['claude:a'])
    svc.unlock('com260', { holder: 'user:troy' })
    const result = await granted
    expect(result.lease!.holder).toBe('claude:a')
    svc.authorize('com260', { holder: 'claude:a', token: result.token })
  })

  it('allows only people to steal, with a reason, and tells the previous holder', async () => {
    const svc = service()
    const events: unknown[] = []
    svc.events.on('event', event => events.push(event))
    const agent = await svc.lock('com260', 'claude:s1', '长任务')
    expect(() => svc.steal('com260', 'claude:s2', '急用')).toThrow(/只有人/)
    expect(() => svc.steal('com260', 'user:troy', ' ')).toThrow(/原因/)
    svc.steal('com260', 'user:troy', '板子卡死，需要手动处理')
    expect(svc.board('com260').lease!.holder).toBe('user:troy')
    expect(events).toContainEqual({ type: 'lease-stolen', board: 'com260', from: 'claude:s1', by: 'user:troy', reason: '板子卡死，需要手动处理' })
    expect(() => svc.authorize('com260', { holder: 'claude:s1', token: agent.token })).toThrow(/正被 user:troy/)
  })
})

describe('Home Assistant buttons', () => {
  it('returns from fastboot only after the reset that comes late', async () => {
    const bench = new Bench([])
    const sleeps: Array<{ ms: number, calls: number, done: () => void }> = []
    const svc = service(bench, undefined, ms => new Promise(resolve => { sleeps.push({ ms, calls: bench.calls.length, done: resolve }) }))
    const lease = await svc.lock('com260', 'claude:s1', '内存启动')
    let returned = false
    const pressed = svc.fastboot('com260', { holder: 'claude:s1', token: lease.token }).then(() => { returned = true })
    while (!sleeps.length) await new Promise(resolve => setTimeout(resolve, 1))
    // The wait comes after the button press, and the board is not in fastboot until it ends.
    expect(sleeps.map(({ ms, calls }) => ({ ms, calls }))).toEqual([{ ms: 6_000, calls: 1 }])
    expect(bench.calls).toEqual(['button.ctrl_001_board_1_fastboot_mode'])
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(returned).toBe(false)
    expect(svc.board('com260').mode).not.toBe('fastboot')
    sleeps[0]!.done()
    await pressed
    expect(svc.board('com260').mode).toBe('fastboot')

    await svc.reset('com260', { holder: 'claude:s1', token: lease.token })
    expect(sleeps).toHaveLength(1)
  })
})

describe('serial gates', () => {
  it('lets only the holder type into a locked board and opens the port again on release', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const lock = await svc.lock('com260', 'claude:s1', '调内核')
    await svc.syncGates('com260')
    expect(bench.gates.get('com260')).toEqual({ token: lock.gateToken, note: 'claude:s1 正在使用 com260（调内核）' })
    // boardd presents the gate token itself, so the holder's input through boardd passes.
    await svc.send('com260', { holder: 'claude:s1', token: lock.token }, { text: 'uname -a', timeoutMs: 20 })
    expect(bench.sent.map(item => item.data)).toEqual(['uname -a\n'])
    // Asking for the lock again re-issues the lease token but keeps the gate token.
    const again = await svc.lock('com260', 'claude:s1', '调内核')
    expect(again.gateToken).toBe(lock.gateToken)
    svc.unlock('com260', { holder: 'claude:s1', token: again.token })
    await svc.syncGates('com260')
    expect(bench.gates.has('com260')).toBe(false)
  })

  it('moves the gate to whoever gets the lock next', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const alice = await svc.lock('com260', 'user:alice', '调试')
    await svc.lock('com260', 'user:bob', '排队', { queue: 'join' })
    svc.unlock('com260', { holder: 'user:alice' })
    await svc.syncGates('com260')
    const bob = await svc.lock('com260', 'user:bob', '排队')
    expect(bob.gateToken).not.toBe(alice.gateToken)
    expect(bench.gates.get('com260')!.token).toBe(bob.gateToken)
    const carol = svc.steal('com260', 'user:carol', '紧急修复')
    await svc.syncGates('com260')
    expect(bench.gates.get('com260')).toEqual({ token: carol.gateToken, note: 'user:carol 正在使用 com260（抢锁）' })
  })

  it('reports a serial-mux without the gate instead of leaving input silently open', async () => {
    const bench = new Bench([])
    bench.oldMux.add('com260')
    const svc = service(bench)
    await svc.lock('com260', 'user:troy', '调试')
    await svc.syncGates('com260')
    expect(svc.board('com260').chips[0]!.gateError).toMatch(/版本太旧，不支持输入闸门/)
    expect(svc.history().actions.find(action => action.kind === 'gate')).toMatchObject({ ok: false, board: 'com260', detail: 'com260' })
    // A free port with an old serial-mux is open, which is what releasing asks for.
    svc.unlock('com260', { holder: 'user:troy' })
    await svc.syncGates('com260')
    expect(svc.board('com260').chips[0]!.gateError).toBeNull()
  })

  it('gates ports again after a scan restarted their daemons', async () => {
    const bench = new Bench([
      { slot: 0, serial: ['/dev/serial/by-id/ftdi-A'], usb: [] },
      { slot: 1, serial: ['/dev/serial/by-id/com260-uart'], usb: [{ path: '3-2.3', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/com260-uart' }] },
    ])
    const svc = service(bench)
    svc.addBoard('user:troy', { name: 'pico', slot: 0, product: 'k3-pico-itx', chips: [{ serialPath: '/dev/serial/by-id/ftdi-A', alias: 'pico' }] })
    // Someone takes the board outside the scan while it runs; the scan still stops every daemon.
    const id = (await svc.startScan('user:troy', { slots: [1], confirmed: true })).id
    const alice = await svc.lock('pico', 'user:alice', '跑测试')
    await svc.syncGates('pico')
    for (let i = 0; i < 200 && svc.scan(id).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    expect(svc.scan(id).status).toBe('done')
    expect(bench.names.get('/dev/serial/by-id/ftdi-A')).toBe('pico')
    expect(bench.gates.get('pico')!.token).toBe(alice.gateToken)
  })

  it('gives leases taken before the upgrade a gate token', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const file = join(dir, 'v1.sqlite')
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE leases (id TEXT PRIMARY KEY, board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL, ended_at TEXT, end_reason TEXT); PRAGMA user_version=1;`)
    old.close()
    const db = openDatabase(file)
    expect(db.prepare('PRAGMA table_info(leases)').all().map(row => row.name)).toContain('gate_token')
    db.prepare(`INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status) VALUES('l1', 'com260', 'user:troy', '旧锁', 'x', '2026-10-29T00:00:00Z', 'held')`).run()
    const bench = new Bench([])
    const svc = new BoardService(bench.options(db))
    svc.addBoard('user:troy', { name: 'com260', slot: 1, chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260' }] })
    await svc.syncGates('com260')
    expect(bench.gates.get('com260')!.token).toMatch(/^[\w-]{32}$/)
    expect((await svc.lock('com260', 'user:troy', '旧锁')).gateToken).toBe(bench.gates.get('com260')!.token)
  })

  it('retires legacy lab boards, their chips, leases, waiters, and lab settings on open', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const file = join(dir, 'v7-with-lab.sqlite')
    const seeded = openDatabase(file)
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`
      PRAGMA user_version=7;
      INSERT INTO boards(name, slot, product, source) VALUES('local-1', 1, 'k3', 'manual');
      INSERT INTO chips(board, die, serial_path, alias) VALUES('local-1', 'die0', '/dev/ttyUSB0', 'local-1');
      INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status)
        VALUES('lease-local', 'local-1', 'user:troy', 'local', 'h1', '2026-10-29T00:00:00Z', 'held');
      INSERT INTO boards(name, product, source, lab, lab_device) VALUES('lab1-sub0', 'k3', 'lab', 'lab1', 'sub0');
      INSERT INTO chips(board, die, serial_path) VALUES('lab1-sub0', 'die0', '/dev/ttyS_0');
      INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status)
        VALUES('lease-lab', 'lab1-sub0', 'user:troy', 'legacy', 'h2', '2026-10-29T00:00:00Z', 'held');
      INSERT INTO lease_waiters(id, board, holder, purpose, queued_at)
        VALUES('waiter-lab', 'lab1-sub0', 'claude:a', 'next', '2026-10-29T00:01:00Z');
      INSERT INTO settings(key, value) VALUES('lab.lab1.enabled', '1');
      INSERT INTO settings(key, value) VALUES('lab.lab1.url', 'http://example.invalid');
      INSERT INTO settings(key, value) VALUES('ha.url', 'http://ha.local:8123');
    `)
    raw.close()

    const db = openDatabase(file)
    expect(db.prepare('SELECT name FROM boards ORDER BY name').all().map(r => r.name)).toEqual(['local-1'])
    expect(db.prepare('SELECT board FROM chips ORDER BY board').all().map(r => r.board)).toEqual(['local-1'])
    expect(db.prepare('SELECT id FROM leases ORDER BY id').all().map(r => r.id)).toEqual(['lease-local'])
    expect(db.prepare('SELECT id FROM lease_waiters').all()).toEqual([])
    expect(db.prepare('SELECT key FROM settings ORDER BY key').all().map(r => r.key)).toEqual(['ha.url'])

    const bench = new Bench([])
    const svc = track(new BoardService(bench.options(db)))
    expect(svc.boards().map(b => b.name)).toEqual(['local-1'])
  })
})

describe('script slots', () => {
  it('adds a slot run by scripts, which can only reset without a fastboot script', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const slot = svc.saveScriptSlot('user:troy', { slot: 5, label: '米家插座', resetScript: 'echo plug off-on' })
    expect(slot).toMatchObject({ slot: 5, kind: 'script', label: '米家插座', canReset: true, canFastboot: false, fastbootScript: null })
    expect(() => svc.saveScriptSlot('user:troy', { slot: 1, resetScript: 'true' })).toThrow(/属于 Home Assistant/)
    expect(() => svc.saveScriptSlot('user:troy', { slot: 6, resetScript: '  ' })).toThrow(/复位脚本不能为空/)

    await svc.lock('slot:5', 'user:troy', '试插座')
    await svc.reset('slot:5', { holder: 'user:troy' })
    expect(bench.scriptRuns).toEqual([{ script: 'echo plug off-on', env: { BOARDS_SLOT: '5', BOARDS_ACTION: 'reset', BOARDS_BOARD: '' } }])
    expect(svc.history().actions[0]).toMatchObject({ kind: 'reset', ok: true, detail: '槽位 5 的复位脚本', message: 'plug off-on' })
    await expect(svc.fastboot('slot:5', { holder: 'user:troy' })).rejects.toThrow(/槽位 5 只能复位/)

    // Adding a fastboot script later lets it switch the board too.
    expect(svc.saveScriptSlot('user:troy', { slot: 5, label: '米家插座', resetScript: 'echo off-on', fastbootScript: 'echo strap' }).canFastboot).toBe(true)
    await svc.fastboot('slot:5', { holder: 'user:troy' })
    expect(bench.scriptRuns.at(-1)!.env.BOARDS_ACTION).toBe('fastboot')
  })

  it('reports a failing script with its exit code', async () => {
    const svc = service(new Bench([]))
    svc.saveScriptSlot('user:troy', { slot: 6, resetScript: 'echo relay offline\nexit 7' })
    await svc.lock('slot:6', 'user:troy', '试')
    await expect(svc.reset('slot:6', { holder: 'user:troy' })).rejects.toThrow(/脚本退出码 7：relay offline/)
    expect(svc.history().actions[0]).toMatchObject({ kind: 'reset', ok: false })
  })

  it('leaves script slots alone when Home Assistant slots change', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    svc.saveScriptSlot('user:troy', { slot: 5, resetScript: 'echo x' })
    // The controller now reports slots 0 and 5; slot 1 keeps its board, slot 5 stays a script slot.
    bench.ha.discover = async () => ({ devices: [], unassigned: [], slots: [0, 5].map(slot => ({ slot, resetEntity: `switch.ctrl_002_board_${slot}_reset`, fastbootEntity: `button.ctrl_002_board_${slot}_fastboot_mode`, device: 'ctrl_002' })) })
    await svc.syncSlots()
    expect(svc.slots().map(slot => [slot.slot, slot.kind, slot.resetEntity])).toEqual([
      [0, 'ha', 'switch.ctrl_002_board_0_reset'], [1, 'ha', 'switch.ctrl_001_board_1_reset'], [5, 'script', null],
    ])
    expect(() => svc.removeScriptSlot('user:troy', 0)).toThrow(/来自 Home Assistant/)
    svc.removeScriptSlot('user:troy', 5)
    expect(svc.slots().map(slot => slot.slot)).toEqual([0, 1])
  })

  it('finds a reset-only slot\'s serial port by its boot log and registers the board under the name given', async () => {
    const bench = new Bench([{ slot: 5, serial: ['/dev/serial/by-id/plug-uart'], usb: [] }])
    const svc = service(bench)
    svc.saveScriptSlot('user:troy', { slot: 5, label: '米家插座', resetScript: 'echo off-on' })
    const id = (await svc.startScan('user:troy', { slots: [5], confirmed: true })).id
    for (let i = 0; i < 200 && svc.scan(id).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    const scan = svc.scan(id)
    expect(scan.status).toBe('done')
    expect(scan.result).toEqual([{ slot: 5, board: null, flags: ['这个槽位只能复位，没有下载口，读不到型号'], chips: [{ die: 'die0', serialPath: '/dev/serial/by-id/plug-uart', downloadUsbPath: null, usbId: null, product: null, pending: true }] }])
    // Two reset rounds and no extra reset at the end: the board is already booting normally.
    expect(bench.scriptRuns.map(run => run.env.BOARDS_ACTION)).toEqual(['reset', 'reset'])
    expect(bench.calls).toEqual([])

    const [proposal] = svc.state('user:troy').proposals
    expect(proposal).toMatchObject({ kind: 'new-board', slot: 5, summary: '槽位 5 发现新板子（只能复位，读不到型号，填板名后应用）' })
    await expect(svc.resolveProposals('user:troy', [proposal!.id], 'apply')).rejects.toThrow(/槽位 5 的新板子要先填板名/)
    await expect(svc.resolveProposals('user:troy', [proposal!.id], 'apply', { [proposal!.id]: 'bad name' })).rejects.toThrow(/板名不合法/)
    await expect(svc.resolveProposals('user:troy', [proposal!.id], 'apply', { [proposal!.id]: 'com260' })).rejects.toThrow(/已有板子 com260/)
    await svc.resolveProposals('user:troy', [proposal!.id], 'apply', { [proposal!.id]: 'mijia-dev' })
    expect(svc.board('mijia-dev')).toMatchObject({ slot: 5, product: null, source: 'scan' })
    expect(svc.board('mijia-dev').chips[0]).toMatchObject({ serialPath: '/dev/serial/by-id/plug-uart', alias: 'mijia-dev' })
    expect(bench.names.get('/dev/serial/by-id/plug-uart')).toBe('mijia-dev')
  })

  async function scanSlot(svc: BoardService, slot: number) {
    const id = (await svc.startScan('user:troy', { slots: [slot], confirmed: true })).id
    for (let i = 0; i < 200 && svc.scan(id).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    return svc.scan(id)
  }

  it('names each port after its die once a board gains a second chip, in the same batch as other changes', async () => {
    const bench = new Bench([{ slot: 4, serial: ['/dev/serial/by-path/a'], usb: [] }])
    const svc = service(bench)
    svc.saveScriptSlot('user:troy', { slot: 4, label: '米家插座', resetScript: 'echo off-on' })
    await scanSlot(svc, 4)
    const [found] = svc.state('user:troy').proposals
    await svc.resolveProposals('user:troy', [found!.id], 'apply', { [found!.id]: 'gemini' })
    expect(bench.names.get('/dev/serial/by-path/a')).toBe('gemini')

    // The second chip's port answers too now.
    bench.wiring[0]!.serial.push('/dev/serial/by-path/b')
    await scanSlot(svc, 4)
    const proposals = svc.state('user:troy').proposals
    expect(proposals.map(item => item.summary)).toEqual(['gemini 新增芯片 die1，串口 /dev/serial/by-path/b'])
    await svc.resolveProposals('user:troy', proposals.map(item => item.id), 'apply')
    expect(svc.board('gemini').chips.map(chip => [chip.die, chip.serialPath, chip.alias])).toEqual([
      ['die0', '/dev/serial/by-path/a', 'gemini-die0'], ['die1', '/dev/serial/by-path/b', 'gemini-die1'],
    ])
    expect(bench.names).toEqual(new Map([['/dev/serial/by-path/a', 'gemini-die0'], ['/dev/serial/by-path/b', 'gemini-die1']]))
  })

  it('keeps a reset-only board\'s dies when a scan hears only some of its ports', async () => {
    const bench = new Bench([{ slot: 4, serial: ['/dev/serial/by-path/b'], usb: [] }])
    const svc = service(bench)
    svc.saveScriptSlot('user:troy', { slot: 4, resetScript: 'echo off-on' })
    svc.addBoard('user:troy', { name: 'gemini', slot: 4, chips: [{ die: 'die0', serialPath: '/dev/serial/by-path/a' }, { die: 'die1', serialPath: '/dev/serial/by-path/b' }] })
    const scan = await scanSlot(svc, 4)
    // Only die1's port printed this time: it keeps its die, and die0 is reported, not moved.
    expect(scan.result[0]!.chips.map(chip => [chip.die, chip.serialPath])).toEqual([['die1', '/dev/serial/by-path/b']])
    expect(scan.result[0]!.flags).toContain('gemini.die0 的串口这次没有响应，登记保持不变')
    expect(svc.state('user:troy').proposals).toEqual([])
  })

  it('separates ports that ended up sharing one name when consoles are restored', async () => {
    const bench = new Bench([{ slot: 4, serial: ['/dev/serial/by-path/a', '/dev/serial/by-path/b'], usb: [] }])
    const svc = service(bench)
    svc.saveScriptSlot('user:troy', { slot: 4, resetScript: 'echo off-on' })
    svc.addBoard('user:troy', { name: 'gemini', slot: 4, chips: [{ die: 'die0', serialPath: '/dev/serial/by-path/a', alias: 'gemini' }, { die: 'die1', serialPath: '/dev/serial/by-path/b', alias: 'gemini' }] })
    await svc.restoreConsoles()
    expect(svc.board('gemini').chips.map(chip => chip.alias)).toEqual(['gemini-die0', 'gemini-die1'])
    expect(bench.names.get('/dev/serial/by-path/a')).toBe('gemini-die0')
    expect(bench.names.get('/dev/serial/by-path/b')).toBe('gemini-die1')
    expect([...bench.names.values()]).not.toContain('gemini')
  })

  it('serializes concurrent console bindings from restores and proposal applies', async () => {
    const bench = new Bench([{ slot: 4, serial: ['/dev/serial/by-path/a', '/dev/serial/by-path/b'], usb: [] }])
    const db = openDatabase(join(dir, 'boards.sqlite'))
    const base = bench.options(db)
    const inFlight = new Map<string, number>()
    const maxInFlight = new Map<string, number>()
    const svc = new BoardService({
      ...base,
      mux: {
        ...base.mux,
        start: async (adapter, alias) => {
          const current = (inFlight.get(alias) ?? 0) + 1
          inFlight.set(alias, current)
          maxInFlight.set(alias, Math.max(maxInFlight.get(alias) ?? 0, current))
          try {
            await new Promise(resolve => setTimeout(resolve, 15))
            return await base.mux.start(adapter, alias)
          } finally {
            inFlight.set(alias, (inFlight.get(alias) ?? 1) - 1)
          }
        },
      },
    })
    svc.saveScriptSlot('user:troy', { slot: 4, resetScript: 'echo off-on' })
    svc.addBoard('user:troy', {
      name: 'gemini',
      slot: 4,
      chips: [
        { die: 'die0', serialPath: '/dev/serial/by-path/a', alias: 'gemini-die0' },
        { die: 'die1', serialPath: '/dev/serial/by-path/b', alias: 'gemini-die1' },
      ],
    })
    db.prepare(`INSERT INTO proposals(id, scan_id, kind, board, slot, summary, change, status) VALUES(?,?,?,?,?,?,?,'pending')`)
      .run('prop-1', 'scan-1', 'serial-moved', 'gemini', 4, 'gemini.die0 串口更新', JSON.stringify({ die: 'die0', serialPath: '/dev/serial/by-path/a' }))

    const [first, second] = await Promise.all([
      svc.restoreConsoles(),
      svc.restoreConsoles(),
      svc.resolveProposals('user:troy', ['prop-1'], 'apply'),
    ])
    expect(first).toEqual([])
    expect(second).toEqual([])
    expect(maxInFlight.get('gemini-die0')).toBe(1)
    expect(maxInFlight.get('gemini-die1')).toBe(1)
    expect(inFlight.get('gemini-die0')).toBe(0)
    expect(inFlight.get('gemini-die1')).toBe(0)
  })

  it('runs scripts with bash or their own interpreter, with the slot in the environment, and stops hung ones', async () => {
    const { scriptRunner } = await import('../src/server/hardware.ts')
    expect(await scriptRunner.run('echo "slot $BOARDS_SLOT $BOARDS_ACTION"; echo oops >&2; exit 3', { BOARDS_SLOT: '5', BOARDS_ACTION: 'reset' }, 5000))
      .toEqual({ code: 3, output: 'slot 5 reset\noops', timedOut: false })
    expect(await scriptRunner.run('#!/bin/sh\necho "from sh"', {}, 5000)).toEqual({ code: 0, output: 'from sh', timedOut: false })
    const hung = await scriptRunner.run('echo started; sleep 30', {}, 300)
    expect(hung).toMatchObject({ timedOut: true, output: 'started' })
  })
})

describe('console and firmware', () => {
  it('sends input under a lease and waits for a pattern', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    await svc.lock('com260', 'user:troy', '调试')
    const result = await svc.send('com260', { holder: 'user:troy' }, { text: 'uname -a', wait: 'root@board' })
    expect(result).toMatchObject({ matched: true })
    expect(bench.sent).toEqual([{ alias: 'com260', data: 'uname -a\n' }])
    expect(await svc.log('com260')).toEqual(['[t] old line'])
    await svc.unlock('com260', { holder: 'user:troy' })
    await expect(svc.send('com260', { holder: 'user:troy' }, { text: 'x' })).rejects.toThrow(/请先拿/)
  })

  it('lists and stages firmware provided by enabled modules and rejects disabled or missing firmware', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const file = shipFirmware('minor-board-info', 'image-v1')
    expect(svc.firmware()).toMatchObject([{ soc: 'k3', purpose: 'minor-board-info', path: file }])
    await svc.lock('com260', 'user:troy', '读型号')
    await svc.stage('com260', { holder: 'user:troy' }, { firmware: 'minor-board-info' })
    expect(bench.staged.get('3-2.3')).toBe(file)
    await expect(svc.stage('com260', { holder: 'user:troy' }, { firmware: 'fsbl' })).rejects.toThrow(/没有已启用模块提供 k3 的固件 fsbl/)
    svc.toggleModule('user:troy', 'test-fw-k3-minor-board-info', false)
    expect(svc.firmware()).toEqual([])
    await expect(svc.stage('com260', { holder: 'user:troy' }, { firmware: 'minor-board-info' })).rejects.toThrow(/没有已启用模块提供 k3 的固件 minor-board-info/)

    // Ambiguity across SoCs rejects when the board's SoC is unknown.
    svc.addBoard('user:troy', { name: 'mystery', slot: 0, chips: [{ serialPath: '/dev/ttyUSB0', alias: 'mystery', downloadUsbPath: '3-2.4' }] })
    shipFirmware('fsbl', 'k3-fsbl', 'k3')
    shipFirmware('fsbl', 'k1-fsbl', 'k1')
    await svc.lock('mystery', 'user:troy', '测试多 SoC 冲突')
    await expect(svc.stage('mystery', { holder: 'user:troy' }, { firmware: 'fsbl' })).rejects.toThrow(/有多个 SoC 的固件叫 fsbl/)
  })

  it('boots from RAM by staging each file in order once the download port is back', async () => {
    const bench = new Bench([])
    bench.usbPresent.push({ path: '3-2.3', usbId: '361c:1001', serial: '????????????', product: null })
    const order: string[] = []
    const run = bench.options().hardware.fastboot.run
    const svc = track(new BoardService({ ...bench.options(openDatabase(join(dir, 'boot.sqlite')), { modulesDir: join(dir, 'modules') }), sleep: async () => {}, bootTiming: { firstMs: 0, laterMs: 0, waitMs: 2, pollMs: 1, fastbootSettleMs: 0 },
      hardware: { ...bench.options().hardware, fastboot: { run: async args => { if (args[2] === 'stage') order.push(args[3]!); return run(args) } } } }))
    svc.addBoard('user:troy', { name: 'com260', slot: 1, chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })
    const files = ['FSBL.bin', 'u-boot-opensbi.itb', 'Image.itb'].map(name => { const file = join(dir, name); writeFileSync(file, name); return file })
    const fsbl = shipFirmware('fsbl', 'shipped FSBL')
    await expect(svc.boot('com260', { holder: 'claude:s1' }, { files })).rejects.toThrow(/请先拿/)
    const { token } = await svc.lock('com260', 'claude:s1', '内存启动内核')
    const claude = { holder: 'claude:s1', token }
    await expect(svc.boot('com260', claude, { files: ['FSBL.bin'] })).rejects.toThrow(/绝对路径/)
    const output = await svc.boot('com260', claude, { files })
    expect(order).toEqual(files)
    expect(output).toContain('1. ' + files[0])
    expect(svc.detail('com260').actions.filter(action => action.kind === 'boot').map(action => action.ok)).toEqual([true, true, true])

    // A bare name resolves to module-provided firmware.
    order.length = 0
    await svc.boot('com260', claude, { files: ['fsbl', files[2]!] })
    expect(order).toEqual([fsbl, files[2]])
    await expect(svc.boot('com260', claude, { files: ['u-boot-opensbi', files[2]!] })).rejects.toThrow(/没有已启用模块提供固件 u-boot-opensbi/)

    // A stage that never brings the port back stops the boot before the next file.
    order.length = 0
    bench.usbPresent = bench.usbPresent.filter(device => device.path !== '3-2.3')
    await expect(svc.boot('com260', claude, { files })).rejects.toThrow(/第 2 个文件.*没有重新出现/)
    expect(order).toEqual([files[0]])
  })
})

describe('Home Assistant setup', () => {
  it('groups controller entities into slots', () => {
    const found = groupEntities([
      { entity_id: 'switch.ctrl_board_1_reset', device_id: 'd' },
      { entity_id: 'button.ctrl_board_1_fastboot_mode', device_id: 'd' },
      { entity_id: 'switch.ctrl_board_0_reset', device_id: 'd' },
      { entity_id: 'switch.ctrl_status_led', device_id: 'd' },
      { entity_id: 'sensor.ctrl_uptime', device_id: 'd' },
    ], new Map([['d', 'wanlong-board-ctrl-001']]))
    expect(found.slots).toEqual([
      { slot: 0, resetEntity: 'switch.ctrl_board_0_reset', fastbootEntity: null, device: 'wanlong-board-ctrl-001' },
      { slot: 1, resetEntity: 'switch.ctrl_board_1_reset', fastbootEntity: 'button.ctrl_board_1_fastboot_mode', device: 'wanlong-board-ctrl-001' },
    ])
    expect(found.unassigned).toEqual(['switch.ctrl_status_led'])
  })

  it('calls HA services on a fresh connection and reports rejected tokens without echoing them', async () => {
    const seen: Array<{ method: string, url: string, auth: string, connection: string, body: string }> = []
    const server = createHttpServer((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization!, connection: String(req.headers.connection), body })
        if (req.headers.authorization !== 'Bearer good') { res.writeHead(401); return res.end('{}') }
        res.setHeader('Content-Type', 'application/json')
        res.end(req.url === '/api/config' ? '{"location_name":"Lab","version":"2026.5.2"}' : req.url === '/api/' ? '{"message":"API running."}' : '[]')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    try {
      expect(await homeAssistant.verify({ url, token: 'good' })).toBe('API running.；Lab 2026.5.2')
      await homeAssistant.call({ url, token: 'good' }, 'switch.ctrl_board_1_reset')
      expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/services/switch/turn_on', connection: 'close', body: '{"entity_id":"switch.ctrl_board_1_reset"}' })
      const error = await homeAssistant.call({ url, token: 'bad-secret' }, 'button.ctrl_board_1_fastboot_mode').then(() => null, (e: Error) => e)
      expect(error?.message).toBe('Home Assistant 拒绝了令牌（401）')
    } finally { server.close() }
  })

  it('retries a request whose connection never opened, but never resends one that reached HA', async () => {
    // Nothing listens yet: the first attempt is refused and a later one connects.
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const port = (probe.address() as { port: number }).port
    await new Promise<void>(resolve => probe.close(() => resolve()))
    const requests: string[] = []
    const server = createHttpServer((req, res) => {
      requests.push(req.url!)
      if (req.url!.includes('button')) return req.socket.destroy()
      res.setHeader('Content-Type', 'application/json'); res.end('[]')
    })
    setTimeout(() => server.listen(port, '127.0.0.1'), 150)
    const url = `http://127.0.0.1:${port}`
    try {
      await homeAssistant.call({ url, token: 't' }, 'switch.ctrl_board_1_reset')
      await expect(homeAssistant.call({ url, token: 't' }, 'button.ctrl_board_1_fastboot_mode')).rejects.toThrow(/无法连接/)
      expect(requests).toEqual(['/api/services/switch/turn_on', '/api/services/button/press'])
    } finally { server.close() }
  })

  it('keeps slots in step with Home Assistant on its own, without asking anyone', async () => {
    const bench = new Bench([])
    let reported = [0, 1, 2].map(slot => ({ slot, resetEntity: `switch.ctrl_board_${slot}_reset`, fastbootEntity: `button.ctrl_board_${slot}_fastboot_mode`, device: 'ctrl' }))
    bench.ha.discover = async () => ({ devices: [], slots: reported, unassigned: [] })
    const svc = service(bench)
    await svc.testHa('user:troy')
    expect(svc.slots().map(slot => [slot.slot, slot.resetEntity])).toEqual([[0, 'switch.ctrl_board_0_reset'], [1, 'switch.ctrl_board_1_reset'], [2, 'switch.ctrl_board_2_reset']])
    // Slot 0 disappears from HA and is dropped; slot 1 vanishes too but com260 sits there, so it stays.
    reported = reported.filter(slot => slot.slot === 2)
    await svc.startScan('user:troy', { slots: [2], confirmed: true }).catch(() => null)
    expect(svc.slots().map(slot => slot.slot)).toEqual([1, 2])
    // An empty answer changes nothing.
    reported = []
    await svc.testHa('user:troy')
    expect(svc.slots().map(slot => slot.slot)).toEqual([1, 2])
  })

  it('keeps the stored token when only the address changes and never reports it', async () => {
    const svc = service()
    const settings = await svc.configureHa('user:troy', { url: 'http://ha.test:8123/' })
    expect(settings).toMatchObject({ url: 'http://ha.test:8123', hasToken: true, verifyOk: true })
    const bad = await svc.configureHa('user:troy', { url: 'http://ha.test:8123', token: 'wrong' })
    expect(bad).toMatchObject({ verifyOk: false, verifyMessage: 'Home Assistant 拒绝了令牌（401）' })
    expect(JSON.stringify(svc.history())).not.toMatch(/secret-token-value|wrong/)
  })

  it('filters discovered entities by what GET /api/states returns', async () => {
    const sendWs = (socket: NetSocket, payload: unknown) => {
      const data = Buffer.from(JSON.stringify(payload))
      const header = data.length < 126
        ? Buffer.from([0x81, data.length])
        : (() => { const h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(data.length, 2); return h })()
      socket.write(Buffer.concat([header, data]))
    }
    const server = createHttpServer((req, res) => {
      if (req.headers.authorization !== 'Bearer good') { res.writeHead(401); return res.end('{}') }
      if (req.url === '/api/states') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify([
          { entity_id: 'switch.troy_board_0_reset' },
          { entity_id: 'button.troy_board_0_fastboot_mode' },
        ]))
        return
      }
      res.writeHead(404); res.end()
    })
    server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      sendWs(socket as NetSocket, { type: 'auth_required' })
      let buf = Buffer.alloc(0)
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        while (buf.length >= 2) {
          const opcode = buf[0]! & 0x0f
          const masked = (buf[1]! & 0x80) !== 0
          let len = buf[1]! & 0x7f, offset = 2
          if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); offset = 4 }
          const need = offset + (masked ? 4 : 0) + len
          if (buf.length < need) break
          const payload = Buffer.alloc(len)
          if (masked) {
            const mask = buf.subarray(offset, offset + 4)
            for (let i = 0; i < len; i++) payload[i] = buf[offset + 4 + i]! ^ mask[i % 4]!
          } else {
            buf.copy(payload, 0, offset, offset + len)
          }
          buf = buf.subarray(need)
          if (opcode === 0x8) { socket.end(); return }
          if (opcode !== 0x1) continue
          const msg = JSON.parse(payload.toString('utf8'))
          if (msg.type === 'auth') sendWs(socket as NetSocket, { type: 'auth_ok' })
          else if (msg.type === 'config/device_registry/list') {
            sendWs(socket as NetSocket, {
              id: msg.id, type: 'result', success: true,
              result: [
                { id: 'dev-troy', name: 'Troy Board Ctrl 001' },
                { id: 'dev-other', name: 'Other Board Ctrl 001' },
              ],
            })
          } else if (msg.type === 'config/entity_registry/list') {
            sendWs(socket as NetSocket, {
              id: msg.id, type: 'result', success: true,
              result: [
                { entity_id: 'switch.troy_board_0_reset', device_id: 'dev-troy', platform: 'esphome' },
                { entity_id: 'button.troy_board_0_fastboot_mode', device_id: 'dev-troy', platform: 'esphome' },
                { entity_id: 'switch.other_board_0_reset', device_id: 'dev-other', platform: 'esphome' },
                { entity_id: 'button.other_board_0_fastboot_mode', device_id: 'dev-other', platform: 'esphome' },
              ],
            })
          }
        }
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    try {
      const found = await homeAssistant.discover({ url, token: 'good' })
      expect(found).toEqual({
        devices: [{ id: 'dev-troy', name: 'Troy Board Ctrl 001' }],
        slots: [{ slot: 0, resetEntity: 'switch.troy_board_0_reset', fastbootEntity: 'button.troy_board_0_fastboot_mode', device: 'Troy Board Ctrl 001' }],
        unassigned: [],
      })
    } finally { server.close() }
  })

})

describe('scan', () => {
  const wiring = [
    { slot: 0, serial: ['/dev/serial/by-id/ftdi-A'], usb: [{ path: '3-6.4.3', usbId: '361c:1001', product: 'k3-pico-itx', serial: '/dev/serial/by-id/ftdi-A' }] },
    { slot: 1, serial: ['/dev/serial/by-id/com260-uart'], usb: [{ path: '3-2.3', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/com260-uart' }] },
  ]

  async function finish(svc: BoardService, id: string) {
    for (let i = 0; i < 200 && svc.scan(id).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    return svc.scan(id)
  }

  it('needs confirmation and every lease up front', async () => {
    const svc = service(new Bench(wiring))
    await expect(svc.startScan('user:troy', { confirmed: false })).rejects.toThrow(/确认/)
    await svc.lock('com260', 'claude:x', '忙')
    await expect(svc.startScan('user:troy', { confirmed: true })).rejects.toThrow(/com260 正被 claude:x/)
  })

  it('does not start while any board is held, even outside its scope or by the scanner', async () => {
    const svc = service(new Bench(wiring))
    const agent = await svc.lock('com260', 'claude:x', '忙')
    await expect(svc.startScan('user:troy', { slots: [0], confirmed: true })).rejects.toThrow(/com260 正被 claude:x 使用，扫描未开始/)
    svc.unlock('com260', { holder: 'claude:x', token: agent.token })
    await svc.lock('com260', 'user:troy', '自己拿着')
    await expect(svc.startScan('user:troy', { slots: [0], confirmed: true })).rejects.toThrow(/com260 正被 user:troy/)
  })

  it('maps slots to serial ports, download ports and products, then proposes inventory changes', async () => {
    const bench = new Bench(wiring)
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    const scan = await finish(svc, (await svc.startScan('user:troy', { confirmed: true })).id)
    expect(scan.status).toBe('done')
    expect(scan.result).toEqual([
      { slot: 0, board: null, flags: [], chips: [{ die: 'die0', serialPath: '/dev/serial/by-id/ftdi-A', downloadUsbPath: '3-6.4.3', usbId: '361c:1001', product: 'k3-pico-itx', pending: false }] },
      { slot: 1, board: 'com260', flags: [], chips: [{ die: 'die0', serialPath: '/dev/serial/by-id/com260-uart', downloadUsbPath: '3-2.3', usbId: '361c:1001', product: 'k3_com260', pending: false }] },
    ])
    // Both slots were restored by a reset and the scan's own leases are gone.
    expect(bench.calls.filter(call => call.endsWith('_reset'))).toEqual(['switch.ctrl_001_board_0_reset', 'switch.ctrl_001_board_1_reset'])
    expect(svc.boards().every(board => board.lease === null)).toBe(true)
    expect(svc.evidence(scan.id).some(item => item.body.includes('product_name=k3_com260'))).toBe(true)
    // The scan trusted no earlier daemon: it stopped them all and listened on fresh ones, which it then took down
    // because no registered board claims those ports yet.
    expect(bench.started).toEqual([['/dev/serial/by-id/com260-uart', 'port-com260-uart'], ['/dev/serial/by-id/ftdi-A', 'port-ftdi-A']])
    expect(bench.stopped).toEqual(['com260', 'port-com260-uart', 'port-ftdi-A'])
    expect(bench.names).toEqual(new Map())

    const proposals = svc.state('user:troy').proposals
    expect(proposals.map(item => item.summary)).toEqual([
      '槽位 0 发现新板子（k3-pico-itx）',
      'com260.die0 串口 /dev/ttyUSB1 → /dev/serial/by-id/com260-uart',
    ])
    await svc.resolveProposals('user:troy', proposals.map(item => item.id), 'apply')
    expect(svc.board('k3-pico-itx-slot0')).toMatchObject({ slot: 0, product: 'k3-pico-itx', soc: 'k3', source: 'scan' })
    // Applying renames each identified port's daemon after its board.
    expect(svc.board('k3-pico-itx-slot0').chips[0]).toMatchObject({ serialPath: '/dev/serial/by-id/ftdi-A', alias: 'k3-pico-itx-slot0', downloadUsbPath: '3-6.4.3' })
    expect(svc.board('com260').chips[0]).toMatchObject({ serialPath: '/dev/serial/by-id/com260-uart', alias: 'com260' })
    expect(bench.names).toEqual(new Map([['/dev/serial/by-id/com260-uart', 'com260'], ['/dev/serial/by-id/ftdi-A', 'k3-pico-itx-slot0']]))
  })

  it('uses suggested new-board name when nothing typed, lets a typed name override it, and rejects invalid or clashing names', async () => {
    const bench = new Bench(wiring)
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    await finish(svc, (await svc.startScan('user:troy', { slots: [0], confirmed: true })).id)
    const proposal = svc.state('user:troy').proposals.find(item => item.kind === 'new-board')!
    expect(proposal.change.name).toBe('k3-pico-itx-slot0')

    // Invalid typed name is rejected and leaves the proposal pending.
    await expect(svc.resolveProposals('user:troy', [proposal.id], 'apply', { [proposal.id]: 'bad name!' })).rejects.toThrow(/板名不合法/)
    // Clashing typed name is rejected and leaves the proposal pending.
    await expect(svc.resolveProposals('user:troy', [proposal.id], 'apply', { [proposal.id]: 'com260' })).rejects.toThrow(/已有板子/)
    // Valid typed name overrides the suggested name.
    await svc.resolveProposals('user:troy', [proposal.id], 'apply', { [proposal.id]: 'my-pico-0' })
    expect(svc.board('my-pico-0')).toMatchObject({ slot: 0, product: 'k3-pico-itx', source: 'scan' })

    // When nothing is typed, the suggested name is used.
    svc.removeBoard('user:troy', 'my-pico-0')
    await finish(svc, (await svc.startScan('user:troy', { slots: [0], confirmed: true })).id)
    const again = svc.state('user:troy').proposals.find(item => item.kind === 'new-board')!
    await svc.resolveProposals('user:troy', [again.id], 'apply')
    expect(svc.board('k3-pico-itx-slot0')).toMatchObject({ slot: 0, product: 'k3-pico-itx', source: 'scan' })
  })

  it('still finds a download port that was already up from an earlier fastboot press', async () => {
    const bench = new Bench(wiring)
    // Slot 1 was left in boot-ROM mode: its download port is present before the scan starts.
    bench.usbPresent.push({ path: '3-2.3', usbId: '361c:1001', serial: '????????????', product: null, devnum: 3 })
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    const scan = await finish(svc, (await svc.startScan('user:troy', { slots: [1], confirmed: true })).id)
    expect(scan.result[0]!.chips[0]).toMatchObject({ downloadUsbPath: '3-2.3', product: 'k3_com260' })
  })

  it('keeps the ROM banner in the evidence even though it starts with NUL bytes', async () => {
    const svc = service(new Bench(wiring))
    const scan = await finish(svc, (await svc.startScan('user:troy', { slots: [1], confirmed: true })).id)
    const round = svc.evidence(scan.id).find(item => item.label.startsWith('第 1 次 fastboot'))!
    expect(round.body).toBe('sys: 0x10001200\r\nROM: usb download handler\r\n')
  })

  it('does not register a board whose product it could not read', async () => {
    // Serial answers on slot 0, but its download cable is missing, so minor-board-info cannot run.
    const bench = new Bench([{ slot: 0, serial: ['/dev/serial/by-id/ftdi-A'], usb: [] }])
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    const scan = await finish(svc, (await svc.startScan('user:troy', { slots: [0], confirmed: true })).id)
    expect(scan.result[0]!.flags).toEqual(['fastboot 后没有出现下载口', '认不出型号，没有登记为板子；按上面的原因处理后重新扫描'])
    expect(svc.state('user:troy').proposals).toEqual([])
    expect(bench.names).toEqual(new Map())
  })

  it('renames a board an earlier scan registered under a placeholder once its product is read', async () => {
    const bench = new Bench(wiring)
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    const db = (svc as unknown as { db: import('node:sqlite').DatabaseSync }).db
    db.prepare(`INSERT INTO boards(name, slot, source) VALUES('board-slot0', 0, 'scan')`).run()
    db.prepare(`INSERT INTO chips(board, die, serial_path, alias) VALUES('board-slot0', 'die0', '/dev/serial/by-id/ftdi-A', 'board-slot0')`).run()
    await svc.lock('board-slot0', 'user:alice', '调试')
    await svc.lock('board-slot0', 'user:bob', '排队', { queue: 'join' })
    const scan = svc.startScan('user:troy', { slots: [0], confirmed: true })
    await expect(scan).rejects.toThrow(/board-slot0 正被 user:alice/)
    svc.unlock('board-slot0', { holder: 'user:alice' })
    svc.unlock('board-slot0', { holder: 'user:bob' })
    await finish(svc, (await svc.startScan('user:troy', { slots: [0], confirmed: true })).id)
    const proposals = svc.state('user:troy').proposals
    expect(proposals.map(item => item.summary)).toContain('board-slot0 读到型号 k3-pico-itx，改名为 k3-pico-itx-slot0')
    await svc.lock('board-slot0', 'user:carol', '持锁时改名')
    await svc.resolveProposals('user:troy', proposals.map(item => item.id), 'apply')
    expect(svc.boards().map(board => board.name)).toContain('k3-pico-itx-slot0')
    expect(svc.board('k3-pico-itx-slot0')).toMatchObject({ product: 'k3-pico-itx', lease: { holder: 'user:carol' } })
    expect(svc.board('k3-pico-itx-slot0').chips[0]).toMatchObject({ alias: 'k3-pico-itx-slot0', downloadUsbPath: '3-6.4.3' })
    expect(bench.names.get('/dev/serial/by-id/ftdi-A')).toBe('k3-pico-itx-slot0')
  })

  it('gives every registered board its serial-mux daemon back when a scan ends', async () => {
    const bench = new Bench(wiring)
    const svc = service(bench)
    shipFirmware('minor-board-info', 'minor')
    const db = (svc as unknown as { db: import('node:sqlite').DatabaseSync }).db
    db.prepare(`UPDATE chips SET serial_path='/dev/serial/by-id/com260-uart' WHERE board='com260'`).run()
    // Slot 0 holds a board outside the scan; its daemon was stopped all the same.
    svc.addBoard('user:troy', { name: 'pico', slot: 0, product: 'k3-pico-itx', chips: [{ serialPath: '/dev/serial/by-id/ftdi-A', alias: 'pico', downloadUsbPath: '3-6.4.3' }] })
    const scan = await finish(svc, (await svc.startScan('user:troy', { slots: [1], confirmed: true })).id)
    expect(scan.status).toBe('done')
    // Nothing changed, so no proposal would have renamed the scan's `port-*` listeners.
    expect(svc.state('user:troy').proposals).toEqual([])
    expect(bench.names).toEqual(new Map([['/dev/serial/by-id/com260-uart', 'com260'], ['/dev/serial/by-id/ftdi-A', 'pico']]))
  })

  it('notices a moved cable and a board that does not answer', async () => {
    const moved = [
      { slot: 0, serial: [], usb: [] },
      { slot: 1, serial: ['/dev/serial/by-id/ftdi-A'], usb: [{ path: '3-2.4', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/ftdi-A' }] },
    ]
    const svc = service(new Bench(moved))
    shipFirmware('minor-board-info', 'minor')
    const scan = await finish(svc, (await svc.startScan('user:troy', { confirmed: true })).id)
    expect(scan.result[0]!.flags).toEqual(['无串口响应（可能没上电、没接线或板子坏了）', 'fastboot 后没有出现下载口'])
    expect(svc.state('user:troy').proposals.map(item => item.kind)).toEqual(['serial-moved', 'download-moved'])
  })

  it('groups two chips on one board and marks unknown non-K3 download ports', async () => {
    const svc = service(new Bench([
      { slot: 1, serial: ['/dev/serial/by-id/d0', '/dev/serial/by-id/d1'], usb: [
        { path: '3-1.2', usbId: '361c:1001', product: 'k3_dual', serial: '/dev/serial/by-id/d1' },
        { path: '3-1.1', usbId: '361c:1001', product: 'k3_dual', serial: '/dev/serial/by-id/d0' },
      ] },
      { slot: 0, serial: ['/dev/serial/by-id/k1'], usb: [{ path: '3-9', usbId: '361c:1000' }] },
    ]))
    shipFirmware('minor-board-info', 'minor')
    const scan = await finish(svc, (await svc.startScan('user:troy', { slots: [0, 1], confirmed: true })).id)
    expect(scan.result[0]!.chips).toEqual([{ die: 'die0', serialPath: '/dev/serial/by-id/k1', downloadUsbPath: '3-9', usbId: '361c:1000', product: null, pending: false }])
    expect(scan.result[0]!.flags).toEqual(['下载口 3-9（361c:1000）不是 K3，型号未知', '认不出型号，没有登记为板子；按上面的原因处理后重新扫描'])
    expect(scan.result[1]!.chips.map(chip => [chip.die, chip.downloadUsbPath, chip.serialPath])).toEqual([
      ['die0', '3-1.1', '/dev/serial/by-id/d0'], ['die1', '3-1.2', '/dev/serial/by-id/d1'],
    ])
    // Slot 1 held com260, so the scan proposes a board swap; each chip's daemon is named <board>-<die>.
    const swap = svc.state('user:troy').proposals.find(item => item.slot === 1)!
    expect(swap.kind).toBe('replace-board')
    await svc.resolveProposals('user:troy', [swap.id], 'apply')
    expect(svc.board('com260').chips.map(chip => [chip.die, chip.alias])).toEqual([['die0', 'com260-die0'], ['die1', 'com260-die1']])
  })

  it('stops between steps when cancelled and still restores touched slots', async () => {
    const bench = new Bench(wiring)
    const svc = service(bench)
    const scan = await svc.startScan('user:troy', { confirmed: true })
    while (!bench.calls.length) await new Promise(resolve => setTimeout(resolve, 1))
    svc.cancelScan('user:troy', scan.id)
    const done = await finish(svc, scan.id)
    expect(done.status).toBe('cancelled')
    expect(bench.calls.filter(call => call.includes('board_1'))).toEqual([])
    expect(bench.calls.at(-1)).toBe('switch.ctrl_001_board_0_reset')
    expect(svc.boards().every(board => board.lease === null)).toBe(true)
  })
})

describe('serial-mux protocol', () => {
  let server: Server
  afterEach(() => new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve()))

  it('handshakes, replays history, streams output and sends base64 input', async () => {
    const home = join(dir, 'mux')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(home, 'sock'), { recursive: true })
    const received: unknown[] = []
    server = createServer(socket => {
      const decoder = new FrameDecoder()
      socket.on('data', chunk => {
        for (const message of decoder.push(chunk)) {
          received.push(message)
          if (message.type === 'hello') {
            const ack = encodeMessage({ type: 'hello_ack', alias: 'com260', device: '/dev/ttyUSB1', baud: 115200, transport: 'serial', terminal_owner: false })
            const history = encodeMessage({ type: 'history', lines: ['[2026-10-28 10:00:00] login:'] })
            // Split frames across writes to exercise the decoder.
            const both = Buffer.concat([ack, history])
            socket.write(both.subarray(0, 7)); socket.write(both.subarray(7))
          }
          if (message.type === 'input') socket.write(encodeMessage({ type: 'output', data: Buffer.from('echo:' + Buffer.from(String(message.data), 'base64')).toString('base64') }))
        }
      })
    })
    await new Promise<void>(resolve => server.listen(join(home, 'sock', 'com260.sock'), resolve))
    const session = await new SerialMux(home).open('com260')
    expect(session.hello).toEqual({ alias: 'com260', device: '/dev/ttyUSB1', baud: 115200, transport: 'serial' })
    expect(session.history).toEqual(['[2026-10-28 10:00:00] login:'])
    const output = new Promise<string>(resolve => session.onOutput(data => resolve(data.toString())))
    session.send('ls\n')
    expect(await output).toBe('echo:ls\n')
    expect(received[0]).toEqual({ type: 'hello', interactive: false })
    session.close()
  })
})

describe('serial-mux input gate', () => {
  let server: Server
  afterEach(() => new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve()))

  /** A daemon that answers the handshake, offering the gate or not, and records what it was sent. */
  async function daemon(capabilities: string[] | undefined) {
    const home = join(dir, 'mux')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(home, 'sock'), { recursive: true })
    const received: Array<Record<string, unknown>> = []
    server = createServer(socket => {
      const decoder = new FrameDecoder()
      socket.on('data', chunk => {
        for (const message of decoder.push(chunk)) {
          received.push(message)
          if (message.type === 'hello') {
            socket.write(encodeMessage({ type: 'hello_ack', alias: 'com260', device: '/dev/ttyUSB1', baud: 115200, transport: 'serial', ...(capabilities ? { capabilities } : {}) }))
            socket.write(encodeMessage({ type: 'history', lines: [] }))
          }
          if (message.type === 'gate_set') socket.write(encodeMessage({ type: 'gate_ack', enabled: true, note: message.note }))
          if (message.type === 'gate_clear') socket.write(encodeMessage({ type: 'gate_ack', enabled: false, note: null }))
        }
      })
    })
    await new Promise<void>(resolve => server.listen(join(home, 'sock', 'com260.sock'), resolve))
    return { mux: new SerialMux(home), received }
  }

  it('sets and clears the gate, and presents the token when opening a session', async () => {
    const { mux, received } = await daemon(['input-gate'])
    await mux.gate('com260', { token: 't0k', note: 'user:troy 正在使用 com260（调试）' })
    await mux.gate('com260', null)
    const session = await mux.open('com260', { token: 't0k' })
    session.close()
    expect(received.filter(message => message.type !== 'hello')).toEqual([
      { type: 'gate_set', token: 't0k', note: 'user:troy 正在使用 com260（调试）' },
      { type: 'gate_clear' },
    ])
    expect(received.filter(message => message.type === 'hello').at(-1)).toEqual({ type: 'hello', interactive: false, token: 't0k' })
  })

  it('refuses to gate through an older serial-mux, which would leave input open', async () => {
    const { mux, received } = await daemon(undefined)
    await expect(mux.gate('com260', { token: 't0k', note: 'x' })).rejects.toThrow(/版本太旧，不支持输入闸门/)
    // Turning the gate off needs nothing from a daemon that has none.
    await mux.gate('com260', null)
    expect(received.map(message => message.type)).toEqual(['hello', 'hello'])
  })
})

describe('boardd API', () => {
  it('serves the CLI over the Unix socket, listens on opted-in hosts and refuses foreign ones', async () => {
    const svc = service()
    const socketPath = join(dir, 'boardd.sock')
    const port = 38000 + Math.floor(Math.random() * 1000)
    const running = await serve(svc, { port, hosts: ['127.0.0.2'], socketPath, uiDir: null })
    try {
      const agent = new BoardsClient(socketPath, 'claude:s9')
      const lock = await agent.lock('com260', '读日志')
      expect(lock.lease!.holder).toBe('claude:s9')
      await expect(new BoardsClient(socketPath, 'claude:other').reset('com260')).rejects.toMatchObject({ status: 423 })
      await agent.unlock('com260', lock.token)
      const ok = await fetch(`http://127.0.0.1:${port}/api/state`)
      expect((await ok.json()).you).toMatch(/^user:/)
      const extra = await fetch(`http://127.0.0.2:${port}/api/state`)
      expect(extra.status).toBe(200)
      // People on the page name themselves; malformed names fall back to the local user.
      expect((await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'X-Boards-User': 'alice' } })).json()).you).toBe('user:alice')
      expect((await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'X-Boards-User': 'a b' } })).json()).you).not.toBe('user:a b')
      const rebinding = await new Promise<number>((resolve, reject) => request({ host: '127.0.0.1', port, path: '/api/state', headers: { Host: `evil.test:${port}` } }, response => { response.resume(); resolve(response.statusCode!) }).on('error', reject).end())
      expect(rebinding).toBe(403)
      const crossSite = await fetch(`http://127.0.0.1:${port}/api/lock`, { method: 'POST', headers: { Origin: 'http://evil.test' }, body: '{}' })
      expect(crossSite.status).toBe(403)
    } finally { await running.close() }
  })
})

describe('history', () => {
  it('returns all actions for returned leases even when a newer lease has many actions, and sets hasMore', async () => {
    let now = Date.parse('2026-10-28T08:00:00Z')
    const bench = new Bench([])
    const svc = service(bench, () => now)

    // Older lease with a reset and a send
    await svc.lock('com260', 'user:alice', '老实验')
    now += 60_000
    await svc.reset('com260', { holder: 'user:alice' })
    now += 60_000
    await svc.send('com260', { holder: 'user:alice' }, { text: 'echo old-lease', timeoutMs: 0 })
    now += 60_000
    svc.unlock('com260', { holder: 'user:alice' })

    // Standalone action outside any lease
    now += 60_000
    svc.updateBoard('user:troy', 'com260', { notes: '备注更新' })

    // Newer lease with 15 sends (far more than limit = 2)
    now += 60_000
    await svc.lock('com260', 'user:bob', '高频串口实验')
    for (let i = 0; i < 15; i++) {
      now += 1_000
      await svc.send('com260', { holder: 'user:bob' }, { text: `cmd-${i}`, timeoutMs: 0 })
    }
    now += 60_000
    svc.unlock('com260', { holder: 'user:bob' })

    // Even with limit = 2, both leases and ALL their actions must be returned.
    const small = svc.history(2)
    expect(small.leases).toHaveLength(2)
    expect(small.actions.some(a => a.kind === 'send' && a.detail?.includes('old-lease'))).toBe(true)
    expect(small.actions.filter(a => a.kind === 'send' && a.detail?.includes('cmd-'))).toHaveLength(15)
    expect(small.actions.some(a => a.kind === 'edit' && a.board === 'com260')).toBe(true)
    // There are > 2 standalone actions from setup (confirmSlots, addBoard, updateBoard), so hasMore is true.
    expect(small.hasMore).toBe(true)

    const all = svc.history(50)
    expect(all.hasMore).toBe(false)
    expect(all.actions[0]!.kind).toBe('unlock')
  })
})

describe('CLI arguments', () => {
  it('reads the pattern after send --wait, while lock --wait stays a switch', () => {
    const send = parseArgs(['send', 'com260', 'printenv ethaddr', '--wait', '=> ', '--timeout', '10s'])
    expect(send.positional).toEqual(['send', 'com260', 'printenv ethaddr'])
    expect(send.flags.get('wait')).toBe('=> ')
    const lock = parseArgs(['lock', 'com260', '--wait', '--for', '调试'])
    expect(lock.flags.get('wait')).toBe(true)
    expect(lock.flags.get('for')).toBe('调试')
  })
})

describe('usb diff', () => {
  it('reports devices that appeared and disappeared', () => {
    const a = { path: '3-2.3', usbId: '361c:1001', serial: null, product: null }
    const b = { path: '3-6', usbId: '0403:6001', serial: null, product: null }
    expect(diffUsb([b], [a, b])).toEqual({ added: [a], removed: [] })
  })
})

describe('multi-port serial adapters', () => {
  // A quad FTDI (1-2.3) has four ttys, one per USB interface, beside a single-port adapter (1-2.1).
  const ports = [['ttyUSB4', '1-2.1', '1.0'], ['ttyUSB5', '1-2.3', '1.0'], ['ttyUSB6', '1-2.3', '1.1'], ['ttyUSB7', '1-2.3', '1.2'], ['ttyUSB8', '1-2.3', '1.3']] as const
  const byPath = (usb: string, iface: string) => `pci-0000:00:14.0-usb-0:${usb.replace(/^\d+-/, '')}:${iface}-port0`

  function sysfs() {
    const sys = join(dir, 'sys'), dev = join(dir, 'dev')
    mkdirSync(join(sys, 'class/tty'), { recursive: true })
    mkdirSync(join(dev, 'serial/by-path'), { recursive: true })
    for (const [tty, usb, iface] of ports) {
      const device = join(sys, 'devices/pci0000:00/0000:00:14.0/usb1/1-2', usb, `${usb}:${iface}`, tty)
      mkdirSync(device, { recursive: true })
      mkdirSync(join(sys, 'class/tty', tty), { recursive: true })
      symlinkSync(device, join(sys, 'class/tty', tty, 'device'))
      mkdirSync(join(sys, 'bus/usb/devices', usb), { recursive: true })
      writeFileSync(join(sys, 'bus/usb/devices', usb, 'idVendor'), '0403\n')
      writeFileSync(join(dev, tty), '')
      symlinkSync(join(dev, tty), join(dev, 'serial/by-path', byPath(usb, iface)))
    }
    return { sys, dev }
  }

  it('tells the ports of one adapter apart by their USB interface', () => {
    const { sys, dev } = sysfs()
    const adapters = listSerialAdapters(dev, sys)
    expect(adapters.map(adapter => [adapter.device.split('/').at(-1), adapter.usbPath, adapter.usbInterface])).toEqual(ports.map(([tty, usb, iface]) => [tty, usb, `${usb}:${iface}`]))
    expect(adapters.map(adapter => adapter.link)).toEqual(ports.map(([, usb, iface]) => join(dev, 'serial/by-path', byPath(usb, iface))))
    // Only the adapter whose ports share one USB port needs the interface in its name.
    expect(adapters.map(adapter => adapterPortName(adapter, adapters))).toEqual(['1-2.1', '1-2.3-1.0', '1-2.3-1.1', '1-2.3-1.2', '1-2.3-1.3'])
  })

  it('starts a daemon for each port, not one for the whole adapter', async () => {
    const home = join(dir, 'mux')
    mkdirSync(join(home, 'run'), { recursive: true })
    mkdirSync(join(home, 'sock'), { recursive: true })
    const mux = new SerialMux(home)
    const calls: string[][] = []
    const run = async (args: string[]) => {
      calls.push(args)
      if (args[0] === 'stop') { rmSync(mux.socketPath(args[1]!), { force: true }); rmSync(join(home, 'run', `${args[1]}.json`), { force: true }) }
      if (args[0] !== 'start') return
      const alias = args[2]!, link = args[5]!
      const iface = link.match(/usb-0:([\d.]+:\d+\.\d+)-port0$/)![1]
      writeFileSync(mux.socketPath(alias), '')
      writeFileSync(join(home, 'run', `${alias}.json`), JSON.stringify({ alias, device: link, baud: 115200, pid: 1, socket: mux.socketPath(alias), usb_port: `pci0000:00/0000:00:14.0/usb/usb-1/usb-${iface.split(':')[0]}/usb-${iface}` }))
    }
    const adapter = (iface: string): SerialAdapter => ({ link: `/dev/serial/by-path/${byPath('1-2.3', iface)}`, device: `/dev/ttyUSB${5 + Number(iface.split('.')[1])}`, usbPath: '1-2.3', usbInterface: `1-2.3:${iface}` })
    for (const iface of ['1.0', '1.1', '1.2', '1.3']) await startAlias(mux, adapter(iface), `port-1-2.3-${iface}`, 115200, run)
    // Each port got its own daemon, and none stopped another port's daemon of the same adapter.
    expect(calls.map(args => args.slice(0, 3))).toEqual(['1.0', '1.1', '1.2', '1.3'].map(iface => ['start', '--alias', `port-1-2.3-${iface}`]))
    expect(mux.daemons().map(daemon => daemon.alias).sort()).toEqual(['port-1-2.3-1.0', 'port-1-2.3-1.1', 'port-1-2.3-1.2', 'port-1-2.3-1.3'])
    // A port already under the name it asks for is left running; a new name for a held port replaces the old one.
    calls.length = 0
    await startAlias(mux, adapter('1.2'), 'port-1-2.3-1.2', 115200, run)
    expect(calls).toEqual([])
    await startAlias(mux, adapter('1.2'), 'gemini-die0', 115200, run)
    expect(calls.map(args => args.slice(0, 3))).toEqual([['stop', 'port-1-2.3-1.2'], ['start', '--alias', 'gemini-die0']])
  })

  it('starts a daemon again after a reboot left its record and socket behind', async () => {
    const home = join(dir, 'mux')
    mkdirSync(join(home, 'run'), { recursive: true })
    mkdirSync(join(home, 'sock'), { recursive: true })
    const mux = new SerialMux(home, () => 'boot-now')
    const usb: Record<string, string> = { pico: '1-2.1', com260: '1-2.2', evb: '1-2.4' }
    const linkOf = (alias: string) => `/dev/serial/by-path/${byPath(usb[alias]!, '1.0')}`
    const record = (alias: string, pid: number, bootId: string | undefined) => {
      const port = usb[alias]!.slice(2)
      writeFileSync(mux.socketPath(alias), '')
      writeFileSync(join(home, 'run', `${alias}.json`), JSON.stringify({ alias, device: linkOf(alias), baud: 115200, pid, socket: mux.socketPath(alias), usb_port: `pci0000:00/0000:00:14.0/usb/usb-1/usb-1.${port}/usb-1.${port}:1.0`, ...(bootId ? { boot_id: bootId } : {}) }))
    }
    // From the last boot, even with a pid that happens to be alive now; from this boot but its process is gone; one running now.
    record('pico', process.pid, 'boot-before')
    record('com260', 2 ** 22 + 7, 'boot-now')
    record('evb', process.pid, 'boot-now')
    expect(mux.daemons().map(daemon => daemon.alias)).toEqual(['evb'])
    expect(mux.records().map(daemon => daemon.alias).sort()).toEqual(['com260', 'evb', 'pico'])
    const calls: string[][] = []
    const run = async (args: string[]) => {
      calls.push(args)
      if (args[0] === 'stop') { rmSync(mux.socketPath(args[1]!), { force: true }); rmSync(join(home, 'run', `${args[1]}.json`), { force: true }) }
      if (args[0] === 'start') record(args[2]!, process.pid, 'boot-now')
    }
    rmSync(join(home, 'run', 'evb.json')); rmSync(mux.socketPath('evb'))
    await startAlias(mux, { link: linkOf('pico'), device: '/dev/ttyUSB1', usbPath: '1-2.1', usbInterface: null }, 'pico', 115200, run)
    expect(calls.map(args => args.slice(0, 3))).toEqual([['stop', 'pico'], ['start', '--alias', 'pico']])
    expect(mux.daemons().map(daemon => daemon.alias)).toEqual(['pico'])
  })
})

describe('kernel wiring', () => {
  it('sends a reset through a bound provider and records the run', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    expect(svc.kernel.registry.findByName('com260')?.scope).toBe('local')
    expect(svc.kernel.registry.resolve('com260', 'lab.power@1')?.provider.id).toBe('local')
    expect(svc.kernel.registry.resolve('com260', 'lab.download@1')?.provider.id).toBe('local')
    const lease = await svc.lock('com260', 'user:troy', '测试内核')
    await svc.reset('com260', { holder: 'user:troy', token: lease.token })
    expect(bench.calls).toEqual(['switch.ctrl_001_board_1_reset'])
    const run = svc.runs()[0]!
    expect(run).toMatchObject({ target: 'com260', contract: 'lab.power@1', method: 'reset', holder: 'user:troy', status: 'succeeded', exitCode: 0 })
    expect(svc.getRun(run.id)).toMatchObject({ id: run.id })
  })

  it('refuses a mutating call with no lease before any provider runs', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    await expect(svc.reset('com260', { holder: 'user:troy' })).rejects.toThrow(/请先拿/)
    expect(bench.calls).toEqual([])
    expect(svc.runs()).toEqual([])
  })

  it('exposes targets, bindings and lease state through read-only kernel providers', async () => {
    const svc = service()
    const targets = await svc.targets()
    expect(targets.map(target => target.id)).toContain('com260')
    const detail = await svc.target('com260')
    expect(detail).toMatchObject({ id: 'com260', kind: 'board', scope: 'local' })
    expect(detail.bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ contract: 'lab.power@1', provider: 'local' }),
      expect.objectContaining({ contract: 'lab.download@1', provider: 'local' }),
    ]))
    expect(await svc.leaseState('com260')).toBeNull()
    await svc.lock('com260', 'user:troy', '看内核锁状态')
    expect(await svc.leaseState('com260')).toEqual({ holder: 'user:troy', purpose: '看内核锁状态' })
    await expect(svc.target('nope')).rejects.toThrow(/没有目标/)
    expect(svc.runs()).toEqual([])
  })

  it('hydrates boards and slots from SQLite on a fresh BoardService after restart', async () => {
    const bench = new Bench([])
    const db = openDatabase(join(dir, 'restart.sqlite'))
    const svc1 = new BoardService(bench.options(db))
    svc1.confirmSlots('user:troy', [0, 1].map(slot => ({ slot, resetEntity: `switch.ctrl_001_board_${slot}_reset`, fastbootEntity: `button.ctrl_001_board_${slot}_fastboot_mode` })))
    svc1.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })

    const svc2 = new BoardService(bench.options(db))
    const ids = (await svc2.targets()).map(target => target.id)
    expect(ids).toContain('com260')
    expect(ids).toContain('slot:1')

    const svc3 = new BoardService(bench.options(db))
    const detail = await svc3.target('com260')
    expect(detail.bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ contract: 'lab.power@1', provider: 'local' }),
    ]))
    await expect(svc3.target('nope')).rejects.toThrow(/没有目标/)
    expect(await svc3.leaseState('com260')).toBeNull()
  })
})

describe('kernel runs API', () => {
  it('lists runs, targets and leases and answers 404 for unknown ones', async () => {
    const svc = service()
    const socketPath = join(dir, 'runs.sock')
    const port = 39000 + Math.floor(Math.random() * 1000)
    const running = await serve(svc, { port, socketPath, uiDir: null })
    try {
      const client = new BoardsClient(socketPath, 'user:troy')
      expect((await client.runs()).runs).toEqual([])
      await expect(client.run('nope')).rejects.toMatchObject({ status: 404 })
      expect((await client.targets()).targets.map(target => target.id)).toContain('com260')
      expect((await client.target('com260')).bindings).toEqual(expect.arrayContaining([
        expect.objectContaining({ contract: 'lab.power@1', provider: 'local' }),
      ]))
      await expect(client.target('nope')).rejects.toMatchObject({ status: 404 })
      expect((await client.lease('com260')).lease).toBeNull()
      await expect(client.lease('nope')).rejects.toMatchObject({ status: 404 })
    } finally { await running.close() }
  })
})
