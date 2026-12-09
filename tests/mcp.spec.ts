import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/server/db.ts'
import { serve } from '../src/server/http.ts'
import { runMcpStdio } from '../src/server/mcp/stdio.ts'
import { validateManifest } from '../src/server/modules/marketplace.ts'
import { BoardService } from '../src/server/service.ts'
import type { UpdateDriver } from '../src/server/updates.ts'
import { Bench } from './fakes/bench.ts'

const cleanupDirs: string[] = []
afterEach(() => {
  while (cleanupDirs.length) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-test-'))
  cleanupDirs.push(dir)
  return dir
}

function makeUpdateDriver(hasUpdate: boolean): UpdateDriver {
  return {
    current: () => ({ version: '0.1.0', commit: 'aaaa111', shortCommit: 'aaaa111', tag: null }),
    check: async (channel) => ({
      channel,
      currentVersion: '0.1.0',
      currentCommit: 'aaaa111',
      currentTag: null,
      latestVersion: hasUpdate ? 'v0.2.0' : null,
      latestCommit: hasUpdate ? 'bbbb222' : null,
      latestSummary: hasUpdate ? 'release v0.2.0' : null,
      behindCount: null,
      status: hasUpdate ? 'update-available' : 'no-tags',
      updateAvailable: hasUpdate,
      error: null,
    }),
    upgrade: async (channel) => ({
      ok: true,
      channel,
      fromVersion: 'v0.1.0',
      toVersion: 'v0.2.0',
      restartScheduled: false,
      message: 'upgraded',
    }),
  }
}

async function setupEnv(hasUpdate = true) {
  const root = makeTempDir()
  const db = openDatabase(join(root, 'boards.sqlite'))

  const bench = new Bench([
    {
      slot: 1,
      serial: ['/dev/serial/by-id/usb-k3-mcp-slot1'],
      usb: [{ path: '3-1.1', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/usb-k3-mcp-slot1' }],
    },
  ], {
    defaultNames: [['/dev/serial/by-id/usb-k3-mcp-slot1', 'k3_com260-slot1']],
    consoleHistory: () => ['U-Boot 2025.04', '=> '],
    resetLog: () => 'U-Boot reset ok\r\n=> ',
  })

  const service = new BoardService({
    ...bench.options(db),
    modulesDir: null,
    labs: {},
    bootTiming: { firstMs: 0, laterMs: 0, waitMs: 5, pollMs: 1, fastbootSettleMs: 0 },
    scanTiming: { windowMs: 10, quietMs: 5, settleMaxMs: 40, minorMs: 10, rounds: 1 },
    updateDriver: makeUpdateDriver(hasUpdate),
  })

  service.saveScriptSlot('user:troy', {
    slot: 1,
    label: 'Slot 1',
    resetScript: '#!/bin/sh\necho reset',
    fastbootScript: '#!/bin/sh\necho fastboot',
  })
  service.addBoard('user:troy', {
    name: 'k3_com260-slot1',
    slot: 1,
    product: 'k3_com260',
    chips: [{
      die: 'die0',
      serialPath: '/dev/serial/by-id/usb-k3-mcp-slot1',
      alias: 'k3_com260-slot1',
      downloadUsbPath: '3-1.1',
      usbId: '361c:1001',
    }],
  })
  await service.checkBoardlabUpdateQuiet()

  const port = 39600 + Math.floor(Math.random() * 400)
  const socketPath = join(root, 'boardd.sock')
  const server = await serve(service, { port, socketPath, uiDir: null })
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    root,
    db,
    bench,
    service,
    server,
    port,
    socketPath,
    baseUrl,
    cleanup: async () => {
      await server.close()
      service.modulesManager.stopAll()
      db.close()
    },
  }
}

async function mcpPost(
  baseUrl: string,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number, sessionId: string | null, json: any }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id'),
    json: text ? JSON.parse(text) : null,
  }
}

describe('BoardLab MCP server (Streamable HTTP & stdio)', () => {
  it('supports initialize, tools/list, resources, prompts, updateNotice piggyback, auto lease tokens, and session lifecycle over HTTP /mcp', async () => {
    const env = await setupEnv(true)
    try {
      // 1. Initialize session A
      const init = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'claude-code', version: '1.0' } },
      })
      expect(init.status).toBe(200)
      expect(init.sessionId).toBeTruthy()
      const sidA = init.sessionId!
      expect(init.json.result.protocolVersion).toBe('2025-03-26')
      expect(init.json.result.serverInfo.name).toBe('boardlab')
      expect(init.json.result.capabilities.tools.listChanged).toBe(true)
      expect(init.json.result.instructions).toContain('board_lock')

      // 2. Notification returns 202 Accepted
      const notif = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }, { 'Mcp-Session-Id': sidA })
      expect(notif.status).toBe(202)
      expect(notif.json).toBeNull()

      // 3. tools/list contains core board & update tools
      const toolsRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }, { 'Mcp-Session-Id': sidA })
      const toolNames = (toolsRes.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(toolNames).toEqual(expect.arrayContaining([
        'board_list', 'board_show', 'board_log', 'board_lock', 'board_unlock',
        'board_reset', 'board_fastboot', 'board_send', 'board_boot', 'board_flash',
        'board_fastboot_status', 'board_fastboot_command', 'boardlab_updates', 'boardlab_modules',
      ]))

      // 4. board_list returns boards + Phase 1 updateNotice piggyback
      const listRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'board_list', arguments: {} },
      }, { 'Mcp-Session-Id': sidA })
      expect(listRes.json.result.isError).toBeUndefined()
      expect(listRes.json.result.structuredContent.boards).toHaveLength(1)
      expect(listRes.json.result.structuredContent.updateNotice).toContain('v0.2.0')

      // 5. Reset BEFORE lock returns isError: true with [locked]
      const resetNoLock = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'board_reset', arguments: { board: 'k3_com260-slot1' } },
      }, { 'Mcp-Session-Id': sidA })
      expect(resetNoLock.json.result.isError).toBe(true)
      expect(resetNoLock.json.result.content[0].text).toContain('[locked]')

      // 6. Lock in session A -> token stored automatically; reset, fastboot, send, log, flash all work without passing token
      const lockRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'board_lock', arguments: { board: 'k3_com260-slot1', purpose: 'MCP integration test' } },
      }, { 'Mcp-Session-Id': sidA })
      expect(lockRes.json.result.isError).toBeUndefined()
      expect(lockRes.json.result.structuredContent.lease.board).toBe('k3_com260-slot1')

      const resetOk = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'board_reset', arguments: { board: 'k3_com260-slot1' } },
      }, { 'Mcp-Session-Id': sidA })
      expect(resetOk.json.result.isError).toBeUndefined()
      expect(resetOk.json.result.structuredContent.ok).toBe(true)

      const sendRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'board_send', arguments: { board: 'k3_com260-slot1', text: 'version', newline: true, timeoutMs: 0 } },
      }, { 'Mcp-Session-Id': sidA })
      expect(sendRes.json.result.isError).toBeUndefined()

      // 7. Second MCP session B cannot reset while A holds lease, can queue & unqueue
      const initB = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'cursor', version: '1.0' } },
      })
      const sidB = initB.sessionId!
      expect(sidB).not.toBe(sidA)

      const resetByB = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'board_reset', arguments: { board: 'k3_com260-slot1' } },
      }, { 'Mcp-Session-Id': sidB })
      expect(resetByB.json.result.isError).toBe(true)
      expect(resetByB.json.result.content[0].text).toContain('[locked]')

      const queueB = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'board_queue', arguments: { board: 'k3_com260-slot1', purpose: 'wait turn' } },
      }, { 'Mcp-Session-Id': sidB })
      expect(queueB.json.result.structuredContent.acquired).toBe(false)
      expect(queueB.json.result.structuredContent.queued.position).toBe(1)

      await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'board_unqueue', arguments: { board: 'k3_com260-slot1' } },
      }, { 'Mcp-Session-Id': sidB })

      // 8. Unlock in session A
      const unlockRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'board_unlock', arguments: { board: 'k3_com260-slot1' } },
      }, { 'Mcp-Session-Id': sidA })
      expect(unlockRes.json.result.isError).toBeUndefined()
      expect(unlockRes.json.result.structuredContent.ok).toBe(true)

      // 9. Resources & Templates & Prompts
      const resList = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 9, method: 'resources/list' }, { 'Mcp-Session-Id': sidA })
      expect(resList.json.result.resources.map((r: { uri: string }) => r.uri)).toContain('boardlab://updates')

      const readUpdates = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 10,
        method: 'resources/read',
        params: { uri: 'boardlab://updates' },
      }, { 'Mcp-Session-Id': sidA })
      const parsedUpdates = JSON.parse(readUpdates.json.result.contents[0].text)
      expect(parsedUpdates.boardlab.latestVersion).toBe('v0.2.0')

      const readBoardLog = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 11,
        method: 'resources/read',
        params: { uri: 'boardlab://boards/k3_com260-slot1/log' },
      }, { 'Mcp-Session-Id': sidA })
      expect(readBoardLog.json.result.contents[0].text).toContain('U-Boot')

      const promptsRes = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 12,
        method: 'prompts/get',
        params: { name: 'kernel_memory_boot', arguments: { board: 'k3_com260-slot1', imagePath: '/tmp/Image.itb' } },
      }, { 'Mcp-Session-Id': sidA })
      expect(promptsRes.json.result.messages[0].content.text).toContain('board_boot')

      // 10. Batch JSON-RPC request
      const batch = await mcpPost(env.baseUrl, [
        { jsonrpc: '2.0', id: 20, method: 'ping' },
        { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'boardlab_updates', arguments: { check: false } } },
      ], { 'Mcp-Session-Id': sidA })
      expect(Array.isArray(batch.json)).toBe(true)
      expect(batch.json).toHaveLength(2)
      expect(batch.json[1].result.structuredContent.boardlab.latestVersion).toBe('v0.2.0')

      // 11. DELETE /mcp terminates session
      const del = await fetch(`${env.baseUrl}/mcp`, { method: 'DELETE', headers: { 'Mcp-Session-Id': sidA } })
      expect(del.status).toBe(204)
      const afterDel = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 99, method: 'ping' }, { 'Mcp-Session-Id': sidA })
      expect(afterDel.status).toBe(404)
    } finally {
      await env.cleanup()
    }
  })

  it('bridges stdio JSON-RPC over Unix socket /mcp with session tokens and error handling', async () => {
    const env = await setupEnv(false)
    try {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()

      const lines: string[] = []
      let buf = ''
      stdout.setEncoding('utf8')
      stdout.on('data', chunk => {
        buf += chunk
        let idx
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (line) lines.push(line)
        }
      })

      const waitLines = async (count: number) => {
        const deadline = Date.now() + 5000
        while (lines.length < count && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 15))
        }
        expect(lines.length).toBeGreaterThanOrEqual(count)
      }

      const stdioDone = runMcpStdio({
        socketPath: env.socketPath,
        holder: 'mcp:stdio-test',
        stdin,
        stdout,
        stderr,
      })

      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n')
      await waitLines(1)
      expect(JSON.parse(lines[0]!).result.serverInfo.name).toBe('boardlab')

      // Notification produces no stdout line
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

      // Malformed JSON returns -32700 parse error without crashing
      stdin.write('{not valid json\n')
      await waitLines(2)
      expect(JSON.parse(lines[1]!).error.code).toBe(-32700)

      // Lock -> Reset -> Unlock over stdio
      stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'board_lock', arguments: { board: 'k3_com260-slot1', purpose: 'stdio test' } },
      }) + '\n')
      await waitLines(3)
      expect(JSON.parse(lines[2]!).result.isError).toBeUndefined()

      stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'board_reset', arguments: { board: 'k3_com260-slot1' } },
      }) + '\n')
      await waitLines(4)
      expect(JSON.parse(lines[3]!).result.structuredContent.ok).toBe(true)

      stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'board_unlock', arguments: { board: 'k3_com260-slot1' } },
      }) + '\n')
      await waitLines(5)
      expect(JSON.parse(lines[4]!).result.structuredContent.ok).toBe(true)

      stdin.end()
      await stdioDone
    } finally {
      await env.cleanup()
    }
  })

  it('prints valid stdio and Streamable HTTP MCP client config via `boards mcp config`', () => {
    const out = execFileSync(process.execPath, [resolve('dist/cli.js'), 'mcp', 'config', '--port', '38127'], {
      encoding: 'utf8',
    })
    const parsed = JSON.parse(out) as {
      stdio: { mcpServers: { boardlab: { type: string, command: string, args: string[] } } }
      streamableHttp: { mcpServers: { boardlab: { type: string, url: string, headers?: Record<string, string> } } }
    }
    expect(parsed.stdio.mcpServers.boardlab).toEqual({
      type: 'stdio',
      command: 'boards',
      args: ['mcp'],
    })
    expect(parsed.streamableHttp.mcpServers.boardlab).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:38127/mcp',
    })
  })

  it('forwards --state-dir and --as into `boards mcp config` output', () => {
    const out = execFileSync(
      process.execPath,
      [resolve('dist/cli.js'), 'mcp', 'config', '--port', '38227', '--state-dir', '/tmp/x', '--as', 'claude:demo'],
      { encoding: 'utf8' },
    )
    const parsed = JSON.parse(out) as {
      stdio: { mcpServers: { boardlab: { type: string, command: string, args: string[] } } }
      streamableHttp: { mcpServers: { boardlab: { type: string, url: string, headers?: Record<string, string> } } }
    }
    expect(parsed.stdio.mcpServers.boardlab).toEqual({
      type: 'stdio',
      command: 'boards',
      args: ['mcp', '--state-dir', '/tmp/x', '--as', 'claude:demo'],
    })
    expect(parsed.streamableHttp.mcpServers.boardlab).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:38227/mcp',
      headers: { 'X-Boards-Holder': 'claude:demo' },
    })
  })

  it('exposes static and runtime ($/mcpTools) module MCP tools, enforces requiresLock, and pushes notifications/tools/list_changed', async () => {
    const root = makeTempDir()
    const db = openDatabase(join(root, 'boards.sqlite'))
    const emptyReg = join(root, 'empty.json')
    writeFileSync(emptyReg, JSON.stringify({ schemaVersion: 1, name: 'Empty', updatedAt: new Date().toISOString(), modules: [] }))

    // Create a local module declaring both static manifest.mcp.tools and runtime $/mcpTools push
    const modDir = join(root, 'tools-telemetry')
    mkdirSync(modDir, { recursive: true })
    writeFileSync(join(modDir, 'manifest.json'), JSON.stringify({
      id: 'tools-telemetry',
      name: 'Telemetry Sensor',
      category: 'tools',
      version: '0.1.0',
      entry: 'node index.mjs',
      contracts: ['lab.telemetry@1'],
      mcp: {
        tools: [
          {
            name: 'read_temp',
            description: 'Read board temperature in Celsius',
            readOnlyHint: true,
            inputSchema: {
              type: 'object',
              properties: { board: { type: 'string' } },
              required: ['board'],
            },
          },
          {
            name: 'set_voltage',
            description: 'Adjust rail voltage on a locked board',
            destructiveHint: true,
            requiresLock: true,
            inputSchema: {
              type: 'object',
              properties: {
                board: { type: 'string' },
                volts: { type: 'number' },
              },
              required: ['board', 'volts'],
            },
          },
        ],
      },
    }, null, 2))
    writeFileSync(join(modDir, 'index.mjs'), `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'mcp/call') {
    const { name, arguments: args, lease, config } = msg.params
    if (name === 'read_temp') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { board: args.board, tempC: 42.5, unit: 'C', config } }) + '\\n')
      return
    }
    if (name === 'set_voltage') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { board: args.board, volts: args.volts, leaseHolder: lease?.holder ?? null } }) + '\\n')
      return
    }
    if (name === 'calibrate') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { calibrated: true, mode: args.mode ?? 'auto' } }) + '\\n')
      return
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown tool ' + name } }) + '\\n')
    return
  }
  if (msg.method === 'action/publish_dynamic') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: '$/mcpTools',
      params: {
        tools: [{
          name: 'calibrate',
          description: 'Run runtime sensor calibration',
          inputSchema: { type: 'object', properties: { mode: { type: 'string' } } },
        }],
      },
    }) + '\\n')
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`)

    // Validate manifest error cases too
    expect(() => validateManifest({
      id: 'bad-mod', name: 'Bad', category: 'tools', version: '0.1.0', entry: 'node index.mjs', contracts: [],
      mcp: { tools: [{ name: 'bad tool!', description: 'x' }] },
    }, 'test')).toThrow(/不合法/)

    const bench = new Bench([])
    const service = new BoardService({
      ...bench.options(db),
      modulesDir: null,
      managedModulesDir: join(root, 'modules'),
      labs: {},
    })
    db.prepare(`UPDATE module_sources SET enabled=0, url=? WHERE id='official'`).run(pathToFileURL(emptyReg).href)
    service.addBoard('user:troy', {
      name: 'k3-lab-1',
      chips: [{ die: 'die0', serialPath: '/dev/ttyUSB0', alias: 'k3-lab-1' }],
    })
    await service.installModule('user:troy', { localPath: modDir, mode: 'link' })

    const port = 39600 + Math.floor(Math.random() * 400)
    const socketPath = join(root, 'boardd.sock')
    const server = await serve(service, { port, socketPath, uiDir: null })
    const baseUrl = `http://127.0.0.1:${port}`

    const sseCtrl = new AbortController()
    const sseMessages: Array<{ method?: string }> = []
    let sseReaderDone: Promise<void> | null = null

    try {
      const init = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'phase3-test' } },
      })
      const sid = init.sessionId!

      // Open SSE channel for notifications/tools/list_changed
      const sseRes = await fetch(`${baseUrl}/mcp`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream', 'Mcp-Session-Id': sid },
        signal: sseCtrl.signal,
      })
      expect(sseRes.status).toBe(200)
      sseReaderDone = (async () => {
        const reader = sseRes.body!.getReader()
        const dec = new TextDecoder()
        let buf = ''
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            let idx
            while ((idx = buf.indexOf('\n\n')) >= 0) {
              const block = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              const data = block.split('\n').find(l => l.startsWith('data:'))?.slice(5).trim()
              if (data) sseMessages.push(JSON.parse(data))
            }
          }
        } catch {}
      })()

      const waitSseCount = async (expected: number) => {
        const deadline = Date.now() + 4000
        while (sseMessages.length < expected && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 20))
        }
        expect(sseMessages.length).toBeGreaterThanOrEqual(expected)
      }

      // 1. Static module MCP tools appear in tools/list and boardlab_modules
      const list1 = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const names1 = (list1.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(names1).toContain('mod_tools_telemetry_read_temp')
      expect(names1).toContain('mod_tools_telemetry_set_voltage')

      const modsRes = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'boardlab_modules', arguments: {} },
      }, { 'Mcp-Session-Id': sid })
      const telMod = modsRes.json.result.structuredContent.modules.find((m: { manifest: { id: string } }) => m.manifest.id === 'tools-telemetry')
      expect(telMod.mcpTools.map((t: { name: string }) => t.name)).toEqual(['read_temp', 'set_voltage'])

      // 2. Read-only module tool succeeds without lock
      const tempRes = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'mod_tools_telemetry_read_temp', arguments: { board: 'k3-lab-1' } },
      }, { 'Mcp-Session-Id': sid })
      expect(tempRes.json.result.isError).toBeUndefined()
      expect(tempRes.json.result.structuredContent.tempC).toBe(42.5)

      // 3. requiresLock tool is blocked before lock, succeeds after session lock (receiving lease metadata!)
      const voltBlocked = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'mod_tools_telemetry_set_voltage', arguments: { board: 'k3-lab-1', volts: 3.3 } },
      }, { 'Mcp-Session-Id': sid })
      expect(voltBlocked.json.result.isError).toBe(true)
      expect(voltBlocked.json.result.content[0].text).toContain('[locked]')

      await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'board_lock', arguments: { board: 'k3-lab-1', purpose: 'voltage test' } },
      }, { 'Mcp-Session-Id': sid })

      const voltOk = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'mod_tools_telemetry_set_voltage', arguments: { board: 'k3-lab-1', volts: 3.3 } },
      }, { 'Mcp-Session-Id': sid })
      expect(voltOk.json.result.isError).toBeUndefined()
      expect(voltOk.json.result.structuredContent.volts).toBe(3.3)
      expect(voltOk.json.result.structuredContent.leaseHolder).toMatch(/^mcp:phase3-test-/)

      await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'board_unlock', arguments: { board: 'k3-lab-1' } },
      }, { 'Mcp-Session-Id': sid })

      // 4. Runtime $/mcpTools notification dynamically registers a new tool & broadcasts notifications/tools/list_changed
      await service.runModuleAction('user:troy', 'tools-telemetry', 'publish_dynamic', {})
      await waitSseCount(1)
      expect(sseMessages[0]?.method).toBe('notifications/tools/list_changed')

      const list2 = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const names2 = (list2.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(names2).toContain('mod_tools_telemetry_calibrate')

      const calRes = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'mod_tools_telemetry_calibrate', arguments: { mode: 'fast' } },
      }, { 'Mcp-Session-Id': sid })
      expect(calRes.json.result.structuredContent).toEqual({ calibrated: true, mode: 'fast' })

      // 5. Disabling module removes its MCP tools & broadcasts notifications/tools/list_changed
      service.toggleModule('user:troy', 'tools-telemetry', false)
      await waitSseCount(2)
      expect(sseMessages[1]?.method).toBe('notifications/tools/list_changed')

      const list3 = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 11, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const names3 = (list3.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(names3).not.toContain('mod_tools_telemetry_read_temp')
      expect(names3).not.toContain('mod_tools_telemetry_calibrate')

      const callAfterDisable = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'mod_tools_telemetry_read_temp', arguments: { board: 'k3-lab-1' } },
      }, { 'Mcp-Session-Id': sid })
      expect(callAfterDisable.json.result.isError).toBe(true)
      expect(callAfterDisable.json.result.content[0].text).toContain('[not-found]')

      // Verify audit history recorded module-mcp calls
      const hist = service.history(20)
      expect(hist.actions.some(a => a.kind === 'module-mcp' && a.detail === 'tools-telemetry:read_temp' && a.ok)).toBe(true)
      expect(hist.actions.some(a => a.kind === 'module-mcp' && a.detail === 'tools-telemetry:set_voltage' && a.ok)).toBe(true)

      // 6. Verify real compiled `dist/cli.js mcp --state-dir ...` stdio child process receives live notifications/tools/list_changed
      const child = spawn(process.execPath, [resolve('dist/cli.js'), 'mcp', '--state-dir', root, '--as', 'mcp:cli-e2e'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const cliLines: Array<Record<string, any>> = []
      let cliBuf = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        cliBuf += chunk
        let idx
        while ((idx = cliBuf.indexOf('\n')) >= 0) {
          const line = cliBuf.slice(0, idx).trim()
          cliBuf = cliBuf.slice(idx + 1)
          if (line) cliLines.push(JSON.parse(line))
        }
      })
      const waitCli = async (pred: () => boolean) => {
        const deadline = Date.now() + 5000
        while (!pred() && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
        expect(pred()).toBe(true)
      }
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n')
        await waitCli(() => cliLines.some(m => m.id === 1))
        expect(cliLines.find(m => m.id === 1)?.result?.serverInfo?.name).toBe('boardlab')

        // Give SSE subscription a moment to attach, then re-enable tools-telemetry -> stdio receives tools/list_changed!
        await new Promise(r => setTimeout(r, 100))
        service.toggleModule('user:troy', 'tools-telemetry', true)
        await waitCli(() => cliLines.some(m => m.method === 'notifications/tools/list_changed'))

        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n')
        await waitCli(() => cliLines.some(m => m.id === 2))
        const cliTools = (cliLines.find(m => m.id === 2)?.result?.tools as Array<{ name: string }>).map(t => t.name)
        expect(cliTools).toContain('mod_tools_telemetry_read_temp')

        child.stdin.end()
        await new Promise<void>(resolveExit => child.once('exit', () => resolveExit()))
      } finally {
        if (child.exitCode === null) child.kill('SIGTERM')
      }
    } finally {
      sseCtrl.abort()
      await sseReaderDone
      await server.close()
      service.modulesManager.stopAll()
      db.close()
    }
  }, 15_000)
})
