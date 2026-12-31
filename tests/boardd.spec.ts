import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { BoardsClient } from '../src/shared/client.ts'
import { parseArgs } from '../src/cli/main.ts'
import { openDatabase } from '../src/server/db.ts'
import { adapterPortName, diffUsb, listSerialAdapters, type SerialAdapter, type UsbDevice } from '../src/server/hardware.ts'
import { serve } from '../src/server/http.ts'
import { BoardService, type ServiceOptions } from '../src/server/service.ts'
import { slotCapabilities } from '../src/server/slots.ts'
import { Bench } from './fakes/bench.ts'
import { freePort } from './helpers/ports.ts'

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

/** Seed two fake-power slots (0 and 1) and one registered board on slot 1. */
function service(bench = new Bench([]), now?: () => number, sleep?: (ms: number) => Promise<void>) {
  const db = openDatabase(join(dir, 'boards.sqlite'))
  const svc = track(new BoardService({ ...bench.options(db, { modulesDir: join(dir, 'modules'), sleep }), now, sleep }))
  for (const slot of [0, 1]) {
    svc.saveSlot('user:troy', {
      slot,
      module: 'fake-power',
      config: {
        resetEntity: `switch.ctrl_001_board_${slot}_reset`,
        fastbootEntity: `button.ctrl_001_board_${slot}_fastboot_mode`,
      },
    })
  }
  svc.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })
  return svc
}

describe('inventory', () => {
  it('starts empty: no boards until a scan or a person registers one', () => {
    const svc = new BoardService(new Bench([]).options(openDatabase(join(dir, 'empty.sqlite'))))
    expect(svc.state('user:troy')).toMatchObject({ boards: [], slots: [] })
  })

  it('registers boards by hand and exports TOML', async () => {
    const svc = service()
    expect(svc.board('com260')).toMatchObject({ slot: 1, product: 'k3_com260', soc: 'k3', source: 'manual' })
    expect(() => svc.addBoard('user:troy', { name: 'other', slot: 1 })).toThrow(/槽位 1 已有/)
    expect(svc.exportToml()).toContain('[boards.com260.die0]')
    await svc.removeBoard('user:troy', 'com260')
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
  it('takes holders only in their full form; the entry points normalize them', async () => {
    const svc = service()
    for (const holder of ['codex:session-1', 'gemini:x', 'USER:troy', ' user:troy', 'user:a b']) {
      await expect(svc.lock('com260', holder, '调试')).rejects.toThrow(/持有人格式不对.*agent:<主人>:<客户端>\/<会话>/)
    }
    expect(svc.board('com260').lease).toBeNull()
  })

  it('lets only the holder operate and never expires a lock', async () => {
    let now = Date.parse('2026-10-28T10:00:00Z')
    const bench = new Bench([])
    const svc = service(bench, () => now)
    const agent = await svc.lock('com260', 'agent:troy:claude/s1', '看启动日志')
    await expect(svc.lock('com260', 'user:troy', 'x')).rejects.toThrow(/正被 agent:troy:claude\/s1 使用/)
    await expect(svc.reset('com260', { holder: 'agent:troy:claude/s1' })).rejects.toThrow(/正被 agent:troy:claude\/s1 使用/)
    await expect(svc.reset('com260', { holder: 'user:troy' })).rejects.toThrow(/正被/)
    await svc.reset('com260', { holder: 'agent:troy:claude/s1', token: agent.token })
    expect(bench.calls).toEqual(['switch.ctrl_001_board_1_reset'])
    now += 30 * 24 * 3_600_000
    expect(svc.board('com260').lease!.holder).toBe('agent:troy:claude/s1')
    // Asking again while holding re-issues the token; the old one stops working.
    const again = await svc.lock('com260', 'agent:troy:claude/s1', '看启动日志')
    expect(again.lease!.id).toBe(agent.lease!.id)
    expect(() => svc.authorize('com260', { holder: 'agent:troy:claude/s1', token: agent.token })).toThrow(/正被/)
    svc.authorize('com260', { holder: 'agent:troy:claude/s1', token: again.token })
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
    const granted = svc.lock('com260', 'agent:troy:claude/a', '排队', { queue: 'wait' })
    const abort = new AbortController()
    const leaving = svc.lock('com260', 'agent:troy:claude/b', '排队', { queue: 'wait', signal: abort.signal })
    await new Promise(resolve => setTimeout(resolve, 5))
    abort.abort()
    await expect(leaving).rejects.toThrow(/停止排队/)
    expect(svc.board('com260').waiters.map(waiter => waiter.holder)).toEqual(['agent:troy:claude/a'])
    svc.unlock('com260', { holder: 'user:troy' })
    const result = await granted
    expect(result.lease!.holder).toBe('agent:troy:claude/a')
    svc.authorize('com260', { holder: 'agent:troy:claude/a', token: result.token })
  })

  it('allows only people to steal, with a reason, and tells the previous holder', async () => {
    const svc = service()
    const events: unknown[] = []
    svc.events.on('event', event => events.push(event))
    const agent = await svc.lock('com260', 'agent:troy:claude/s1', '长任务')
    expect(() => svc.steal('com260', 'agent:troy:claude/s2', '急用')).toThrow(/只有人/)
    expect(() => svc.steal('com260', 'user:troy', ' ')).toThrow(/原因/)
    svc.steal('com260', 'user:troy', '板子卡死，需要手动处理')
    expect(svc.board('com260').lease!.holder).toBe('user:troy')
    expect(events).toContainEqual({ type: 'lease-stolen', board: 'com260', from: 'agent:troy:claude/s1', by: 'user:troy', reason: '板子卡死，需要手动处理' })
    expect(() => svc.authorize('com260', { holder: 'agent:troy:claude/s1', token: agent.token })).toThrow(/正被 user:troy/)
  })
})

describe('power buttons', () => {
  it('returns from fastboot only after the reset that comes late', async () => {
    const bench = new Bench([])
    const sleeps: Array<{ ms: number, calls: number, done: () => void }> = []
    const svc = service(bench, undefined, ms => new Promise(resolve => { sleeps.push({ ms, calls: bench.calls.length, done: resolve }) }))
    const lease = await svc.lock('com260', 'agent:troy:claude/s1', '内存启动')
    let returned = false
    const pressed = svc.fastboot('com260', { holder: 'agent:troy:claude/s1', token: lease.token }).then(() => { returned = true })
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

    await svc.reset('com260', { holder: 'agent:troy:claude/s1', token: lease.token })
    expect(sleeps).toHaveLength(1)
    const actions = svc.history().actions
    expect(actions.find(a => a.kind === 'fastboot')).toMatchObject({ ok: true, detail: '槽位 1' })
    expect(actions.find(a => a.kind === 'reset')).toMatchObject({ ok: true, detail: '槽位 1' })
  })
})

describe('serial gates', () => {
  it('lets only the holder type into a locked board and opens the port again on release', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const lock = await svc.lock('com260', 'agent:troy:claude/s1', '调内核')
    await svc.syncGates('com260')
    expect(bench.gates.get('com260')).toEqual({ token: lock.gateToken, note: 'agent:troy:claude/s1 正在使用 com260（调内核）' })
    // boardd presents the gate token itself, so the holder's input through boardd passes.
    await svc.send('com260', { holder: 'agent:troy:claude/s1', token: lock.token }, { text: 'uname -a', timeoutMs: 20 })
    expect(bench.sent.map(item => item.data)).toEqual(['uname -a\n'])
    // Asking for the lock again re-issues the lease token but keeps the gate token.
    const again = await svc.lock('com260', 'agent:troy:claude/s1', '调内核')
    expect(again.gateToken).toBe(lock.gateToken)
    svc.unlock('com260', { holder: 'agent:troy:claude/s1', token: again.token })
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

  it('reports a console backend without the gate instead of leaving input silently open', async () => {
    const bench = new Bench([])
    bench.noGateAliases.add('com260')
    const svc = service(bench)
    await svc.lock('com260', 'user:troy', '调试')
    await svc.syncGates('com260')
    expect(svc.board('com260').chips[0]!.gateError).toMatch(/版本太旧，不支持输入闸门/)
    expect(svc.history().actions.find(action => action.kind === 'gate')).toMatchObject({ ok: false, board: 'com260', detail: 'com260' })
    // A free port without gate support is open, which is what releasing asks for.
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
      INSERT INTO settings(key, value) VALUES('update.channel', 'stable');
    `)
    raw.close()

    const db = openDatabase(file)
    expect(db.prepare('SELECT name FROM boards ORDER BY name').all().map(r => r.name)).toEqual(['local-1'])
    expect(db.prepare('SELECT board FROM chips ORDER BY board').all().map(r => r.board)).toEqual(['local-1'])
    expect(db.prepare('SELECT id FROM leases ORDER BY id').all().map(r => r.id)).toEqual(['lease-local'])
    expect(db.prepare('SELECT id FROM lease_waiters').all()).toEqual([])
    expect(db.prepare('SELECT key FROM settings ORDER BY key').all().map(r => r.key)).toEqual(['update.channel'])

    const bench = new Bench([])
    const svc = track(new BoardService(bench.options(db)))
    expect(svc.boards().map(b => b.name)).toEqual(['local-1'])
  })

  it('migrates v8 databases (slots, legacy power-* modules, and ha.* settings) cleanly to v9 and preserves across reopen', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const createV8 = (file: string, includeHaModule: boolean) => {
      const raw = new DatabaseSync(file)
      raw.exec(`
        PRAGMA user_version=8;
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE slots (
          slot INTEGER PRIMARY KEY, reset_entity TEXT, fastboot_entity TEXT, device TEXT, confirmed_at TEXT,
          kind TEXT NOT NULL DEFAULT 'ha', label TEXT, reset_script TEXT, fastboot_script TEXT
        );
        CREATE TABLE boards (
          name TEXT PRIMARY KEY, slot INTEGER UNIQUE, serial TEXT, product TEXT, base_mac TEXT, soc TEXT,
          notes TEXT, source TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'unknown', last_seen_at TEXT, lab TEXT, lab_device TEXT
        );
        CREATE TABLE chips (
          board TEXT NOT NULL, die TEXT NOT NULL, serial_path TEXT, baud INTEGER NOT NULL DEFAULT 115200,
          alias TEXT, download_usb_path TEXT, usb_id TEXT, last_seen_at TEXT, PRIMARY KEY(board, die)
        );
        CREATE TABLE leases (
          id TEXT PRIMARY KEY, board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL,
          token_hash TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL,
          ended_at TEXT, end_reason TEXT, gate_token TEXT
        );
        CREATE TABLE lease_waiters (
          id TEXT PRIMARY KEY, board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL, queued_at TEXT NOT NULL
        );
        CREATE TABLE modules (
          id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL DEFAULT '{}',
          source_id TEXT, install_kind TEXT NOT NULL DEFAULT 'legacy', install_path TEXT,
          installed_version TEXT, sha256 TEXT
        );
        CREATE TABLE module_sources (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, auth_token TEXT,
          builtin INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
          insecure_tls INTEGER NOT NULL DEFAULT 0, last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL
        );
        INSERT INTO slots(slot, kind, reset_entity, fastboot_entity, device, confirmed_at)
          VALUES(0, 'ha', 'switch.b0_reset', 'button.b0_fastboot_mode', 'ctrl_001', '2026-10-01T00:00:00Z');
        INSERT INTO slots(slot, kind, label, reset_script, fastboot_script, confirmed_at)
          VALUES(4, 'script', '米家插座', 'echo reset', '', '2026-10-01T00:00:00Z');
        INSERT INTO settings(key, value) VALUES('ha.url', 'http://ha.v8:8123');
        INSERT INTO settings(key, value) VALUES('ha.token', 'v8-secret-token');
        INSERT INTO settings(key, value) VALUES('ha.verify_ok', '1');
        INSERT INTO settings(key, value) VALUES('update.channel', 'preview');
      `)
      if (includeHaModule) {
        raw.exec(`
          INSERT INTO modules(id, enabled, config, install_kind)
            VALUES('power-home-assistant', 1, '{"url":"http://ha.existing:8123"}', 'registry');
          INSERT INTO modules(id, enabled, config, install_kind)
            VALUES('power-custom-slots', 1, '{}', 'registry');
        `)
      }
      raw.close()
    }

    // Case 1: v8 DB with legacy power-* module rows present.
    const fileWithMod = join(dir, 'v8-with-mod.sqlite')
    createV8(fileWithMod, true)
    const db1 = openDatabase(fileWithMod)
    expect(Number(db1.prepare('PRAGMA user_version').get()?.user_version)).toBe(9)
    const slots1 = db1.prepare('SELECT slot, module, label, config, device FROM slots ORDER BY slot').all()
    expect(slots1).toEqual([
      {
        slot: 0,
        module: 'control-home-assistant',
        label: null,
        config: JSON.stringify({ resetEntity: 'switch.b0_reset', fastbootEntity: 'button.b0_fastboot_mode' }),
        device: 'ctrl_001',
      },
      {
        slot: 4,
        module: 'control-custom-slots',
        label: '米家插座',
        config: JSON.stringify({ resetScript: 'echo reset' }),
        device: null,
      },
    ])
    const mods1 = db1.prepare('SELECT id, config FROM modules ORDER BY id').all()
    expect(mods1.map(m => m.id)).toEqual(['control-custom-slots', 'control-home-assistant'])
    // Existing url is preserved; missing token is merged from ha.token.
    const haConf1 = JSON.parse(String(mods1.find(m => m.id === 'control-home-assistant')!.config))
    expect(haConf1).toEqual({ url: 'http://ha.existing:8123', token: 'v8-secret-token' })
    expect(db1.prepare('SELECT key FROM settings ORDER BY key').all().map(r => r.key)).toEqual(['update.channel'])
    db1.close()

    // Reopening v9 DB preserves everything without re-running migration.
    const db1Reopen = openDatabase(fileWithMod)
    expect(db1Reopen.prepare('SELECT slot, module, config FROM slots ORDER BY slot').all()).toEqual([
      {
        slot: 0,
        module: 'control-home-assistant',
        config: JSON.stringify({ resetEntity: 'switch.b0_reset', fastbootEntity: 'button.b0_fastboot_mode' }),
      },
      {
        slot: 4,
        module: 'control-custom-slots',
        config: JSON.stringify({ resetScript: 'echo reset' }),
      },
    ])
    db1Reopen.close()

    // Case 2: v8 DB without control-home-assistant row in modules.
    const fileWithoutMod = join(dir, 'v8-no-mod.sqlite')
    createV8(fileWithoutMod, false)
    const db2 = openDatabase(fileWithoutMod)
    expect(Number(db2.prepare('PRAGMA user_version').get()?.user_version)).toBe(9)
    expect(db2.prepare('SELECT id, config FROM modules').all()).toEqual([
      { id: 'control-home-assistant', config: JSON.stringify({ url: 'http://ha.v8:8123', token: 'v8-secret-token' }) },
    ])
    expect(db2.prepare('SELECT key FROM settings ORDER BY key').all().map(r => r.key)).toEqual(['update.channel'])
    expect(db2.prepare('SELECT slot, module FROM slots ORDER BY slot').all()).toEqual([
      { slot: 0, module: 'control-home-assistant' },
      { slot: 4, module: 'control-custom-slots' },
    ])
    db2.close()
  })
})

describe('control slots', () => {
  it('derives slotCapabilities generically from reset* and fastboot* config keys', () => {
    expect(slotCapabilities({})).toEqual({ canReset: false, canFastboot: false })
    expect(slotCapabilities({ resetEntity: '  ', fastbootUrl: '' })).toEqual({ canReset: false, canFastboot: false })
    expect(slotCapabilities({ resetPin: 'gpio12' })).toEqual({ canReset: true, canFastboot: false })
    expect(slotCapabilities({ resetCmd: 'reboot', fastbootCmd: 'dfu' })).toEqual({ canReset: true, canFastboot: true })
  })

  it('adds a slot owned by a control module, checks capabilities, and passes full config payload to lab.power@1', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    const slot = svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', label: '米家插座', config: { resetScript: 'echo plug off-on' } })
    expect(slot).toMatchObject({ slot: 5, module: 'fake-script', label: '米家插座', canReset: true, canFastboot: false, config: { resetScript: 'echo plug off-on' } })
    expect(() => svc.saveSlot('user:troy', { slot: 1, module: 'fake-script', config: { resetScript: 'true' } })).toThrow(/已被模块 fake-power 占用/)
    expect(() => svc.saveSlot('user:troy', { slot: 6, module: 'fake-script', config: { resetScript: '  ' } })).toThrow(/槽位必须包含复位配置/)
    expect(() => svc.saveSlot('user:troy', { slot: 6, module: 'missing-mod', config: { resetScript: 'echo ok' } })).toThrow(/控制模块 missing-mod 没有安装或没有启用/)

    await svc.lock('slot:5', 'user:troy', '试插座')
    await svc.reset('slot:5', { holder: 'user:troy' })
    expect(bench.scriptRuns).toEqual([{ script: 'echo plug off-on', env: { BOARDS_SLOT: '5', BOARDS_ACTION: 'reset', BOARDS_BOARD: '' } }])
    expect(bench.powerCalls.at(-1)).toMatchObject({
      providerId: 'fake-script',
      method: 'reset',
      config: {
        resetScript: 'echo plug off-on',
        slot: { slot: 5, label: '米家插座', resetScript: 'echo plug off-on' },
        board: null,
        settleMs: 0,
      },
    })
    expect(svc.history().actions[0]).toMatchObject({ kind: 'reset', ok: true, detail: '槽位 5（米家插座）', message: 'plug off-on' })
    await expect(svc.fastboot('slot:5', { holder: 'user:troy' })).rejects.toThrow(/槽位 5 只能复位/)

    // Adding a fastboot key later lets it switch the board too.
    expect(svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', label: '米家插座', config: { resetScript: 'echo off-on', fastbootScript: 'echo strap' } }).canFastboot).toBe(true)
    await svc.fastboot('slot:5', { holder: 'user:troy' })
    expect(bench.scriptRuns.at(-1)!.env.BOARDS_ACTION).toBe('fastboot')
  })

  it('reports a failing control provider call with its error message', async () => {
    const svc = service(new Bench([]))
    svc.saveSlot('user:troy', { slot: 6, module: 'fake-script', config: { resetScript: 'echo relay offline\nexit 7' } })
    await svc.lock('slot:6', 'user:troy', '试')
    await expect(svc.reset('slot:6', { holder: 'user:troy' })).rejects.toThrow(/脚本退出码 7：relay offline/)
    expect(svc.history().actions[0]).toMatchObject({ kind: 'reset', ok: false })
  })

  it('rejects power control when a slot control module is missing or disabled', async () => {
    const bench = new Bench([])
    const db = openDatabase(join(dir, 'disabled-mod.sqlite'))
    const svc = track(new BoardService(bench.options(db)))
    svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', config: { resetScript: 'echo ok' } })
    svc.addBoard('user:troy', { name: 'plug-board', slot: 5 })
    await svc.lock('plug-board', 'user:troy', '测试禁用控制模块')
    // Simulate disabling/uninstalling the control provider while the lease is held.
    svc.kernel.registry.removeProvider('fake-script')
    await expect(svc.reset('plug-board', { holder: 'user:troy' })).rejects.toThrow(/槽位 5 的控制模块 fake-script 没有安装或没有启用/)
  })

  it('removes unoccupied unlocked slots and refuses occupied or locked ones', async () => {
    const svc = service(new Bench([]))
    svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', config: { resetScript: 'echo x' } })
    expect(() => svc.removeSlot('user:troy', 1)).toThrow(/还有板子 com260/)
    await svc.lock('slot:5', 'user:troy', '占用')
    expect(() => svc.removeSlot('user:troy', 5)).toThrow(/正被使用/)
    svc.unlock('slot:5', { holder: 'user:troy' })
    svc.removeSlot('user:troy', 5)
    expect(svc.slots().map(slot => slot.slot)).toEqual([0, 1])
  })

  it('finds a reset-only slot\'s serial port by its boot log and registers the board under the name given', async () => {
    const bench = new Bench([{ slot: 5, serial: ['/dev/serial/by-id/plug-uart'], usb: [] }])
    const svc = service(bench)
    svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', label: '米家插座', config: { resetScript: 'echo off-on' } })
    const id = (await svc.startScan('user:troy', { slots: [5], confirmed: true })).id
    for (let i = 0; i < 200 && svc.scan(id).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    const scan = svc.scan(id)
    expect(scan.status).toBe('done')
    expect(scan.result).toEqual([{ slot: 5, board: null, flags: ['这个槽位只能复位，没有下载口，读不到型号'], chips: [{ die: 'die0', serialPath: '/dev/serial/by-id/plug-uart', downloadUsbPath: null, usbId: null, product: null, pending: true }] }])
    // Two reset rounds and no extra reset at the end: the board is already booting normally.
    expect(bench.scriptRuns.map(run => run.env.BOARDS_ACTION)).toEqual(['reset', 'reset'])
    expect(bench.calls).toEqual(['fake-script:reset:5', 'fake-script:reset:5'])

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
    svc.saveSlot('user:troy', { slot: 4, module: 'fake-script', label: '米家插座', config: { resetScript: 'echo off-on' } })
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
    svc.saveSlot('user:troy', { slot: 4, module: 'fake-script', config: { resetScript: 'echo off-on' } })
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
    svc.saveSlot('user:troy', { slot: 4, module: 'fake-script', config: { resetScript: 'echo off-on' } })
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
    const baseConsole = base.console!()!
    const inFlight = new Map<string, number>()
    const maxInFlight = new Map<string, number>()
    const wrappedConsole = {
      ...baseConsole,
      start: async (adapter: SerialAdapter, alias: string) => {
        const current = (inFlight.get(alias) ?? 0) + 1
        inFlight.set(alias, current)
        maxInFlight.set(alias, Math.max(maxInFlight.get(alias) ?? 0, current))
        try {
          await new Promise(resolve => setTimeout(resolve, 15))
          return await baseConsole.start(adapter, alias)
        } finally {
          inFlight.set(alias, (inFlight.get(alias) ?? 1) - 1)
        }
      },
    }
    const svc = new BoardService({
      ...base,
      console: () => wrappedConsole,
    })
    svc.saveSlot('user:troy', { slot: 4, module: 'fake-script', config: { resetScript: 'echo off-on' } })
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
    await expect(svc.boot('com260', { holder: 'agent:troy:claude/s1' }, { files })).rejects.toThrow(/请先拿/)
    const { token } = await svc.lock('com260', 'agent:troy:claude/s1', '内存启动内核')
    const claude = { holder: 'agent:troy:claude/s1', token }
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

describe('generic module discovery & write-only secrets', () => {
  it('syncs discovered slots, reports conflicts with other modules, and prunes absent unoccupied slots', async () => {
    const modDir = join(dir, 'modules', 'ctrl-discovery')
    mkdirSync(modDir, { recursive: true })
    const stateFile = join(dir, 'discover-slots.json')
    writeFileSync(stateFile, JSON.stringify([
      { slot: 0, resetEntity: 'switch.b0_reset', fastbootEntity: 'button.b0_fastboot', device: 'ctrl-a' },
      { slot: 1, resetEntity: 'switch.b1_reset', device: 'ctrl-a' },
      { slot: 5, resetEntity: 'switch.b5_reset', device: 'ctrl-a' },
    ]))
    writeFileSync(join(modDir, 'manifest.json'), JSON.stringify({
      id: 'ctrl-discovery',
      name: 'Discovery Control',
      category: 'control',
      version: '0.1.0',
      entry: `${process.execPath} index.mjs`,
      contracts: ['lab.power@1'],
      ui: {
        title: 'Discovery',
        fields: [
          { key: 'url', label: 'URL', type: 'string', required: true },
          { key: 'apiKey', label: 'API Key', type: 'password' },
        ],
        actions: [
          { id: 'discover', label: 'Discover' },
          { id: 'echo-secret', label: 'Echo' },
        ],
      },
    }))
    writeFileSync(join(modDir, 'index.mjs'), `
      import { readFileSync } from 'node:fs'
      import { createInterface } from 'node:readline'
      const rl = createInterface({ input: process.stdin })
      rl.on('line', line => {
        if (!line.trim()) return
        const msg = JSON.parse(line)
        if (msg.method === 'action/discover') {
          const slots = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8'))
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, slots } }) + '\\n')
          return
        }
        if (msg.method === 'action/echo-secret') {
          const cfg = msg.params?.config || {}
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, seenUrl: cfg.url, hasKey: cfg.apiKey === 'top-secret-key' } }) + '\\n')
          return
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { message: null } }) + '\\n')
      })
    `)

    const bench = new Bench([])
    const db = openDatabase(join(dir, 'discover.sqlite'))
    const svc = track(new BoardService(bench.options(db, { modulesDir: join(dir, 'modules') })))
    // Slot 5 is already owned by another control provider.
    svc.saveSlot('user:troy', { slot: 5, module: 'fake-script', config: { resetScript: 'echo keep' } })

    // Write-only password field: saved, omitted from POST and GET responses, listed in secretsSet, preserved on empty update.
    const saved = svc.saveModuleConfig('user:troy', 'ctrl-discovery', { url: 'http://ctrl.local', apiKey: 'top-secret-key' })
    expect(saved).toEqual({ id: 'ctrl-discovery', config: { url: 'http://ctrl.local' }, secretsSet: ['apiKey'] })
    expect(svc.moduleConfig('ctrl-discovery')).toEqual({ id: 'ctrl-discovery', config: { url: 'http://ctrl.local' }, secretsSet: ['apiKey'] })

    const updated = svc.saveModuleConfig('user:troy', 'ctrl-discovery', { url: 'http://ctrl-v2.local', apiKey: '' })
    expect(updated).toEqual({ id: 'ctrl-discovery', config: { url: 'http://ctrl-v2.local' }, secretsSet: ['apiKey'] })
    const echo = await svc.runModuleAction('user:troy', 'ctrl-discovery', 'echo-secret') as { seenUrl: string, hasKey: boolean }
    expect(echo).toEqual({ ok: true, seenUrl: 'http://ctrl-v2.local', hasKey: true })

    // Discover upserts slots 0 and 1, leaves slot 5 alone, and reports slot 5 in conflicts.
    const disc1 = await svc.runModuleAction('user:troy', 'ctrl-discovery', 'discover') as { conflicts?: number[] }
    expect(disc1.conflicts).toEqual([5])
    expect(svc.slots().map(s => [s.slot, s.module, s.canReset, s.canFastboot])).toEqual([
      [0, 'ctrl-discovery', true, true],
      [1, 'ctrl-discovery', true, false],
      [5, 'fake-script', true, false],
    ])

    // Register a board on slot 1, then remove both 0 and 1 from discovery: slot 0 is pruned, slot 1 is kept.
    svc.addBoard('user:troy', { name: 'board-on-1', slot: 1 })
    writeFileSync(stateFile, JSON.stringify([
      { slot: 2, resetEntity: 'switch.b2_reset', device: 'ctrl-a' },
    ]))
    await svc.runModuleAction('user:troy', 'ctrl-discovery', 'discover')
    expect(svc.slots().map(s => [s.slot, s.module])).toEqual([
      [1, 'ctrl-discovery'],
      [2, 'ctrl-discovery'],
      [5, 'fake-script'],
    ])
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
    await svc.lock('com260', 'agent:troy:claude/x', '忙')
    await expect(svc.startScan('user:troy', { confirmed: true })).rejects.toThrow(/com260 正被 agent:troy:claude\/x/)
  })

  it('does not start while any board is held, even outside its scope or by the scanner', async () => {
    const svc = service(new Bench(wiring))
    const agent = await svc.lock('com260', 'agent:troy:claude/x', '忙')
    await expect(svc.startScan('user:troy', { slots: [0], confirmed: true })).rejects.toThrow(/com260 正被 agent:troy:claude\/x 使用，扫描未开始/)
    svc.unlock('com260', { holder: 'agent:troy:claude/x', token: agent.token })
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
    await svc.removeBoard('user:troy', 'my-pico-0')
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

  it('gives every registered board its console daemon back when a scan ends', async () => {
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

describe('console without backend module', () => {
  it('marks consoles offline and fails opening or binding when no console backend is active', async () => {
    const bench = new Bench([{ slot: 1, serial: ['/dev/serial/by-id/com260-uart'], usb: [] }])
    const db = openDatabase(join(dir, 'no-console.sqlite'))
    const svc = track(new BoardService({ ...bench.options(db), console: () => null }))
    svc.addBoard('user:troy', {
      name: 'com260',
      slot: 1,
      chips: [{ die: 'die0', serialPath: '/dev/serial/by-id/com260-uart', alias: 'com260' }],
    })

    expect(svc.board('com260').chips[0]!.online).toBe(false)
    await expect(svc.openConsole('com260')).rejects.toThrow('没有启用的控制台模块，请先在「模块」中安装并启用控制台模块')
    const failures = await svc.restoreConsoles()
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('没有启用的控制台模块，请先在「模块」中安装并启用控制台模块')
  })
})

describe('boardd API', () => {
  it('serves the UI and API below an explicit base path while preserving host and origin checks', async () => {
    const svc = service()
    const socketPath = join(dir, 'base-path.sock')
    const uiDir = join(dir, 'ui')
    mkdirSync(uiDir, { recursive: true })
    writeFileSync(join(uiDir, 'index.html'), '<!doctype html><base href="./"><main>BoardLab</main>')
    const port = await freePort()
    const running = await serve(svc, { port, socketPath, uiDir, basePath: '/boardlab-mainline', origin: 'http://boardlab.example.test' })
    try {
      const root = await fetch(`http://127.0.0.1:${port}/api/state`)
      expect(root.status).toBe(404)
      const state = await fetch(`http://127.0.0.1:${port}/boardlab-mainline/api/state`)
      expect(state.status).toBe(200)
      const publicState = await state.json()
      const socketClient = new BoardsClient(socketPath, 'user:local')
      expect((await socketClient.state()).boards).toEqual(publicState.boards)
      const page = await fetch(`http://127.0.0.1:${port}/boardlab-mainline/`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('<base href="./">')
      const redirect = await fetch(`http://127.0.0.1:${port}/boardlab-mainline`, { redirect: 'manual' })
      expect(redirect.status).toBe(308)
      expect(redirect.headers.get('location')).toBe('/boardlab-mainline/')
      const allowedOrigin = await fetch(`http://127.0.0.1:${port}/boardlab-mainline/api/lock`, {
        method: 'POST', headers: { Origin: 'http://boardlab.example.test' }, body: '{}',
      })
      expect(allowedOrigin.status).toBe(400)
      const crossSite = await fetch(`http://127.0.0.1:${port}/boardlab-mainline/api/lock`, {
        method: 'POST', headers: { Origin: 'http://evil.test' }, body: '{}',
      })
      expect(crossSite.status).toBe(403)
      // Another local server on port 80 is a different site.
      for (const Origin of ['http://localhost', 'http://127.0.0.1']) {
        const local = await fetch(`http://127.0.0.1:${port}/boardlab-mainline/api/lock`, { method: 'POST', headers: { Origin }, body: '{}' })
        expect(local.status).toBe(403)
      }
      const requestStatus = (host: string) => new Promise<number>((resolve, reject) => {
        request({ host: '127.0.0.1', port, path: '/boardlab-mainline/api/state', headers: { Host: host } }, response => {
          response.resume()
          response.on('end', () => resolve(response.statusCode!))
        }).on('error', reject).end()
      })
      expect(await requestStatus('evil.test')).toBe(403)
      expect(await requestStatus('boardlab.example.test')).toBe(200)
    } finally { await running.close() }
  })

  it('serves the CLI over the Unix socket, listens on opted-in hosts and refuses foreign ones', async () => {
    const svc = service()
    const socketPath = join(dir, 'boardd.sock')
    const port = await freePort()
    const running = await serve(svc, { port, hosts: ['127.0.0.2'], socketPath, uiDir: null })
    try {
      const agent = new BoardsClient(socketPath, 'claude:s9')
      const lock = await agent.lock('com260', '读日志')
      expect(lock.lease!.holder).toBe(`agent:${userInfo().username}:claude/s9`)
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

  it('serves Modern compatibility endpoints only where mainline backs them', async () => {
    const svc = service()
    const socketPath = join(dir, 'modern-compat.sock')
    const port = await freePort()
    const running = await serve(svc, { port, socketPath, uiDir: null })
    try {
      const backed = [
        '/api/system/version', '/api/models', '/api/module-markets', '/api/openapi.json', '/api', '/api/logs?board=com260',
      ]
      for (const path of backed) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`)
        expect(response.status, path).toBe(200)
        expect(response.headers.get('content-type'), path).toContain('application/json')
      }
      // Capabilities that belong to modules mainline has not installed are absent, not empty shapes.
      const absent = [
        '/api/system/source', '/api/alerts', '/api/human/requests', '/api/console-watch', '/api/chat/sessions',
        '/api/market', '/api/markets', '/api/markets/example/list?path=', '/api/boardctrl/site', '/api/boardctrl/boards',
        '/api/labs/kinds', '/api/labs/slots?id=example', '/api/boot/methods?board=com260', '/api/boot/options?board=com260',
        '/api/flash/tools?board=com260', '/api/relay?board=com260', '/api/serial/config?board=com260', '/api/boots?board=com260',
      ]
      for (const path of absent) {
        expect((await fetch(`http://127.0.0.1:${port}${path}`)).status, path).toBe(404)
      }
      const index = await (await fetch(`http://127.0.0.1:${port}/api`)).json()
      expect(index.described).toEqual(expect.arrayContaining([{ method: 'GET', path: '/api/state', about: '', module: 'boardd' }]))
      // The index says what this boardd serves, so a frontend asks before calling: the Modern reads and writes are
      // listed, and what mainline has no capability for is not.
      expect(index.endpoints).toEqual(expect.arrayContaining(['GET /api/logs', 'GET /api/system/version', 'POST /api/console/input']))
      for (const missing of ['GET /api/boots', 'GET /api/boot-marks', 'GET /api/files/usage', 'GET /api/alerts', 'GET /api/system/source']) {
        expect(index.endpoints, missing).not.toContain(missing)
      }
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
    // There are > 2 standalone actions from setup (saveSlot, addBoard, updateBoard), so hasMore is true.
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

  it('does not read the argument after --check or --refresh as its value', () => {
    const updates = parseArgs(['updates', '--check', '--state-dir', '/tmp/lab', '--json'])
    expect(updates.flags.get('check')).toBe(true)
    expect(updates.flags.get('state-dir')).toBe('/tmp/lab')
    expect(updates.flags.get('json')).toBe(true)
    const market = parseArgs(['module', 'market', '--refresh', '--json'])
    expect(market.flags.get('refresh')).toBe(true)
    expect(market.flags.get('json')).toBe(true)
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
})

describe('kernel wiring', () => {
  it('sends a reset through a bound provider and records the run', async () => {
    const bench = new Bench([])
    const svc = service(bench)
    expect(svc.kernel.registry.findByName('com260')?.scope).toBe('local')
    expect(svc.kernel.registry.resolve('com260', 'lab.power@1')?.provider.id).toBe('fake-power')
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
      expect.objectContaining({ contract: 'lab.power@1', provider: 'fake-power' }),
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
    for (const slot of [0, 1]) {
      svc1.saveSlot('user:troy', { slot, module: 'fake-power', config: { resetEntity: `switch.ctrl_001_board_${slot}_reset`, fastbootEntity: `button.ctrl_001_board_${slot}_fastboot_mode` } })
    }
    svc1.addBoard('user:troy', { name: 'com260', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260', downloadUsbPath: '3-2.3' }] })

    const svc2 = new BoardService(bench.options(db))
    const ids = (await svc2.targets()).map(target => target.id)
    expect(ids).toContain('com260')
    expect(ids).toContain('slot:1')

    const svc3 = new BoardService(bench.options(db))
    const detail = await svc3.target('com260')
    expect(detail.bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ contract: 'lab.power@1', provider: 'fake-power' }),
    ]))
    await expect(svc3.target('nope')).rejects.toThrow(/没有目标/)
    expect(await svc3.leaseState('com260')).toBeNull()
  })
})

describe('kernel runs API', () => {
  it('lists runs, targets and leases and answers 404 for unknown ones', async () => {
    const svc = service()
    const socketPath = join(dir, 'runs.sock')
    const port = await freePort()
    const running = await serve(svc, { port, socketPath, uiDir: null })
    try {
      const client = new BoardsClient(socketPath, 'user:troy')
      expect((await client.runs()).runs).toEqual([])
      await expect(client.run('nope')).rejects.toMatchObject({ status: 404 })
      expect((await client.targets()).targets.map(target => target.id)).toContain('com260')
      expect((await client.target('com260')).bindings).toEqual(expect.arrayContaining([
        expect.objectContaining({ contract: 'lab.power@1', provider: 'fake-power' }),
      ]))
      await expect(client.target('nope')).rejects.toMatchObject({ status: 404 })
      expect((await client.lease('com260')).lease).toBeNull()
      await expect(client.lease('nope')).rejects.toMatchObject({ status: 404 })
    } finally { await running.close() }
  })
})
