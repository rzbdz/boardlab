import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { resolveStdioHolder } from '../src/server/mcp/identity.ts'
import { MCP_SESSION_END_REASON } from '../src/server/mcp/sessions.ts'
import { runMcpStdio } from '../src/server/mcp/stdio.ts'
import { mcpPost, setupEnv } from './helpers/mcp-env.ts'

// Loopback and Unix-socket agents work for the user running boardd unless they name another owner.
const me = userInfo().username

async function initSession(
  baseUrl: string,
  holder?: string,
  clientName = 'safety-test',
): Promise<string> {
  const headers: Record<string, string> = holder ? { 'X-Boards-Holder': holder } : {}
  const init = await mcpPost(baseUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: clientName, version: '1.0' } },
  }, headers)
  expect(init.status).toBe(200)
  expect(init.sessionId).toBeTruthy()
  return init.sessionId!
}

function callTool(
  baseUrl: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return mcpPost(baseUrl, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  }, headers)
}

function rawHttpPost(
  port: number,
  path: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('BoardLab MCP safety and session behaviour', () => {
  it('refuses board_reset, board_send, and board_unlock from another session while keeping session A lease intact', async () => {
    const env = await setupEnv(false)
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')
      const sidB = await initSession(env.baseUrl, 'claude:b', 'session-b')

      const lockA = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'session A exclusive work',
      }, { 'Mcp-Session-Id': sidA })
      expect(lockA.json.result.isError).toBeUndefined()
      expect(lockA.json.result.structuredContent.lease.holder).toBe(`agent:${me}:claude/a`)

      const resetB = await callTool(env.baseUrl, 3, 'board_reset', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidB })
      expect(resetB.json.result.isError).toBe(true)
      expect(resetB.json.result.content[0].text).toContain('[locked]')

      const sendB = await callTool(env.baseUrl, 4, 'board_send', {
        board: 'k3_com260-slot1',
        text: 'version',
        newline: true,
        timeoutMs: 0,
      }, { 'Mcp-Session-Id': sidB })
      expect(sendB.json.result.isError).toBe(true)
      expect(sendB.json.result.content[0].text).toContain('[locked]')

      const unlockB = await callTool(env.baseUrl, 5, 'board_unlock', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidB })
      expect(unlockB.json.result.isError).toBe(true)
      expect(unlockB.json.result.content[0].text).toContain('[locked]')

      // Session A still holds the lease and can operate the board
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/a`)
      const resetA = await callTool(env.baseUrl, 6, 'board_reset', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidA })
      expect(resetA.json.result.isError).toBeUndefined()
      expect(resetA.json.result.structuredContent.ok).toBe(true)
    } finally {
      await env.cleanup()
    }
  })

  it('hands over the lease and session token to a waiting session B when session A unlocks', async () => {
    const env = await setupEnv(false)
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')
      const sidB = await initSession(env.baseUrl, 'claude:b', 'session-b')

      const lockA = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'holder A',
      }, { 'Mcp-Session-Id': sidA })
      expect(lockA.json.result.isError).toBeUndefined()

      // B calls board_lock with wait=true while A holds
      const lockBPromise = callTool(env.baseUrl, 3, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'holder B waiting',
        wait: true,
      }, { 'Mcp-Session-Id': sidB })

      // Wait until B is registered in the board's waiting queue
      const deadline = Date.now() + 3000
      while (env.service.detail('k3_com260-slot1').board.waiters.length === 0 && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 10))
      }
      expect(env.service.detail('k3_com260-slot1').board.waiters.map(w => w.holder)).toContain(`agent:${me}:claude/b`)

      // A unlocks -> B is promoted and receives its own lease token
      const unlockA = await callTool(env.baseUrl, 4, 'board_unlock', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidA })
      expect(unlockA.json.result.isError).toBeUndefined()

      const lockB = await lockBPromise
      expect(lockB.json.result.isError).toBeUndefined()
      expect(lockB.json.result.structuredContent.lease.holder).toBe(`agent:${me}:claude/b`)
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/b`)

      // B's subsequent board_reset succeeds using its own session token
      const resetB = await callTool(env.baseUrl, 5, 'board_reset', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidB })
      expect(resetB.json.result.isError).toBeUndefined()
      expect(resetB.json.result.structuredContent.ok).toBe(true)

      // A can no longer reset
      const resetA = await callTool(env.baseUrl, 6, 'board_reset', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sidA })
      expect(resetA.json.result.isError).toBe(true)
      expect(resetA.json.result.content[0].text).toContain('[locked]')
    } finally {
      await env.cleanup()
    }
  })

  it('releases held lease and records history reason without touching hardware on DELETE /mcp', async () => {
    const env = await setupEnv(false)
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')

      const lockA = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'before delete',
      }, { 'Mcp-Session-Id': sidA })
      expect(lockA.json.result.isError).toBeUndefined()

      const del = await fetch(`${env.baseUrl}/mcp`, {
        method: 'DELETE',
        headers: { 'Mcp-Session-Id': sidA },
      })
      expect(del.status).toBe(204)

      const detail = env.service.detail('k3_com260-slot1')
      expect(detail.board.lease).toBeNull()
      expect(detail.actions.some(a => a.kind === 'unlock' && a.detail === MCP_SESSION_END_REASON && a.ok)).toBe(true)
      expect(env.bench.scriptRuns).toHaveLength(0)
      expect(env.bench.calls).toHaveLength(0)
    } finally {
      await env.cleanup()
    }
  })

  it('releases held lease after 24h TTL sweep evicts an idle session', async () => {
    const env = await setupEnv(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const t0 = new Date('2026-01-01T00:00:00.000Z').getTime()
      vi.setSystemTime(t0)

      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')
      const lockA = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'before ttl sweep',
      }, { 'Mcp-Session-Id': sidA })
      expect(lockA.json.result.isError).toBeUndefined()

      // Advance past the 24h SESSION_TTL_MS and trigger gcSessions() via a new initialize call
      vi.setSystemTime(t0 + 24 * 60 * 60 * 1000 + 1000)
      await initSession(env.baseUrl, 'claude:b', 'session-b')

      // Confirm session A was swept and its lease was released
      const pingA = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 3, method: 'ping' }, { 'Mcp-Session-Id': sidA })
      expect(pingA.status).toBe(404)
      expect(pingA.json.error.code).toBe(-32001)

      const detail = env.service.detail('k3_com260-slot1')
      expect(detail.board.lease).toBeNull()
      expect(detail.actions.some(a => a.kind === 'unlock' && a.detail === MCP_SESSION_END_REASON)).toBe(true)
    } finally {
      vi.useRealTimers()
      await env.cleanup()
    }
  })

  it('releases held lease when a stdio MCP client closes its stream without unlocking', async () => {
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
        holder: 'mcp:stdio-orphan',
        stdin,
        stdout,
        stderr,
      })

      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n')
      await waitLines(1)

      stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'board_lock', arguments: { board: 'k3_com260-slot1', purpose: 'stdio orphan test' } },
      }) + '\n')
      await waitLines(2)
      expect(JSON.parse(lines[1]!).result.isError).toBeUndefined()

      // Close stdio stream without calling board_unlock
      stdin.end()
      await stdioDone

      const detail = env.service.detail('k3_com260-slot1')
      expect(detail.board.lease).toBeNull()
      expect(detail.actions.some(a => a.kind === 'unlock' && a.detail === MCP_SESSION_END_REASON)).toBe(true)
    } finally {
      await env.cleanup()
    }
  })

  it('keeps stateless requests read-only and rejects write tools with [session-required]', async () => {
    const env = await setupEnv(false)
    try {
      // Read-only tools and non-tool methods work without Mcp-Session-Id
      const pingRes = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(pingRes.status).toBe(200)
      expect(pingRes.json.result).toEqual({})

      const listRes = await callTool(env.baseUrl, 2, 'board_list', {}, { 'X-Boards-Holder': 'claude:stateless' })
      expect(listRes.status).toBe(200)
      expect(listRes.json.result.isError).toBeUndefined()
      expect(listRes.json.result.structuredContent.boards).toHaveLength(1)

      // Non-readOnly tools require an initialized session
      const lockRes = await callTool(env.baseUrl, 3, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'stateless lock',
      }, { 'X-Boards-Holder': 'claude:stateless' })
      expect(lockRes.status).toBe(200)
      expect(lockRes.json.result.isError).toBe(true)
      expect(lockRes.json.result.content[0].text).toContain('[session-required]')
      expect(env.service.detail('k3_com260-slot1').board.lease).toBeNull()

      const resetRes = await callTool(env.baseUrl, 4, 'board_reset', {
        board: 'k3_com260-slot1',
      }, { 'X-Boards-Holder': 'claude:stateless' })
      expect(resetRes.status).toBe(200)
      expect(resetRes.json.result.isError).toBe(true)
      expect(resetRes.json.result.content[0].text).toContain('[session-required]')
    } finally {
      await env.cleanup()
    }
  })

  it('refuses board_scan when confirmed is false and resets no slots', async () => {
    const env = await setupEnv(false)
    try {
      const sid = await initSession(env.baseUrl, 'claude:scanner')

      const res = await callTool(env.baseUrl, 2, 'board_scan', {
        confirmed: false,
      }, { 'Mcp-Session-Id': sid })
      expect(res.json.result.isError).toBe(true)
      expect(res.json.result.content[0].text).toContain('[forbidden]')
      expect(env.bench.scriptRuns).toHaveLength(0)
      expect(env.bench.calls).toHaveLength(0)
    } finally {
      await env.cleanup()
    }
  })

  it('refuses board_scan with confirmed=true while any board is locked by anyone', async () => {
    const env = await setupEnv({
      hasUpdate: false,
      extraBoards: [{
        slot: 2,
        name: 'k3_com260-slot2',
        serialPath: '/dev/serial/by-id/usb-k3-mcp-slot2',
        usbPath: '3-1.2',
      }],
    })
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a')
      const sidB = await initSession(env.baseUrl, 'claude:b')

      const lockA = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'active work on slot 1',
      }, { 'Mcp-Session-Id': sidA })
      expect(lockA.json.result.isError).toBeUndefined()

      // Refused for another session even when targeting a different slot
      const scanByB = await callTool(env.baseUrl, 3, 'board_scan', {
        confirmed: true,
        slots: [2],
      }, { 'Mcp-Session-Id': sidB })
      expect(scanByB.json.result.isError).toBe(true)
      expect(scanByB.json.result.content[0].text).toContain('[locked]')

      // Refused for the lock holder itself too
      const scanByA = await callTool(env.baseUrl, 4, 'board_scan', {
        confirmed: true,
      }, { 'Mcp-Session-Id': sidA })
      expect(scanByA.json.result.isError).toBe(true)
      expect(scanByA.json.result.content[0].text).toContain('[locked]')

      expect(env.bench.scriptRuns).toHaveLength(0)
      expect(env.bench.calls).toHaveLength(0)
    } finally {
      await env.cleanup()
    }
  })

  it('refuses disallowed board_fastboot_command actions even when holding the lock', async () => {
    const env = await setupEnv(false)
    try {
      const sid = await initSession(env.baseUrl, 'claude:fb')
      const lockRes = await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'fastboot command check',
      }, { 'Mcp-Session-Id': sid })
      expect(lockRes.json.result.isError).toBeUndefined()

      for (const [idx, action] of ['flash', 'oem', 'boot'].entries()) {
        const res = await callTool(env.baseUrl, 10 + idx, 'board_fastboot_command', {
          board: 'k3_com260-slot1',
          action,
          arg: 'boot',
        }, { 'Mcp-Session-Id': sid })
        expect(res.json.result.isError).toBe(true)
        expect(res.json.result.content[0].text).toContain('[invalid]')
      }
    } finally {
      await env.cleanup()
    }
  })

  it('refuses board_fastboot_command without holding a lock', async () => {
    const env = await setupEnv(false)
    try {
      const sid = await initSession(env.baseUrl, 'claude:fb-nolock')
      const res = await callTool(env.baseUrl, 2, 'board_fastboot_command', {
        board: 'k3_com260-slot1',
        action: 'getvar',
        arg: 'product',
      }, { 'Mcp-Session-Id': sid })
      expect(res.json.result.isError).toBe(true)
      expect(res.json.result.content[0].text).toContain('[locked]')
    } finally {
      await env.cleanup()
    }
  })

  it('rejects POST /mcp with a foreign Origin header with 403', async () => {
    const env = await setupEnv(false)
    try {
      const res = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
      }, { Origin: 'http://evil.example' })
      expect(res.status).toBe(403)
    } finally {
      await env.cleanup()
    }
  })

  it('rejects POST /mcp with a foreign Host header with 403', async () => {
    const env = await setupEnv(false)
    try {
      const res = await rawHttpPost(
        env.port,
        '/mcp',
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        { Host: 'evil.example' },
      )
      expect(res.status).toBe(403)
    } finally {
      await env.cleanup()
    }
  })

  it('returns 404 with JSON-RPC error -32001 for unknown or deleted Mcp-Session-Id', async () => {
    const env = await setupEnv(false)
    try {
      const unknown = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
      }, { 'Mcp-Session-Id': 'unknown-session-id' })
      expect(unknown.status).toBe(404)
      expect(unknown.json.error.code).toBe(-32001)

      const sid = await initSession(env.baseUrl, 'claude:temp')
      const del = await fetch(`${env.baseUrl}/mcp`, {
        method: 'DELETE',
        headers: { 'Mcp-Session-Id': sid },
      })
      expect(del.status).toBe(204)

      const deleted = await mcpPost(env.baseUrl, {
        jsonrpc: '2.0',
        id: 2,
        method: 'ping',
      }, { 'Mcp-Session-Id': sid })
      expect(deleted.status).toBe(404)
      expect(deleted.json.error.code).toBe(-32001)
    } finally {
      await env.cleanup()
    }
  })

  it('handles a JSON-RPC batch in order and omits responses for notifications', async () => {
    const env = await setupEnv(false)
    try {
      const sid = await initSession(env.baseUrl, 'claude:batch')
      const res = await mcpPost(env.baseUrl, [
        { jsonrpc: '2.0', id: 10, method: 'tools/list' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 11, method: 'ping' },
      ], { 'Mcp-Session-Id': sid })

      expect(res.status).toBe(200)
      expect(Array.isArray(res.json)).toBe(true)
      expect(res.json).toHaveLength(2)
      expect(res.json[0].id).toBe(10)
      expect(Array.isArray(res.json[0].result.tools)).toBe(true)
      expect(res.json[1].id).toBe(11)
      expect(res.json[1].result).toEqual({})
    } finally {
      await env.cleanup()
    }
  })

  it('returns HTTP 400 Invalid Request for an empty JSON-RPC batch array', async () => {
    const env = await setupEnv(false)
    try {
      const sid = await initSession(env.baseUrl, 'claude:batch-empty')
      const res = await mcpPost(env.baseUrl, [], { 'Mcp-Session-Id': sid })

      expect(res.status).toBe(400)
      expect(res.json).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      })
    } finally {
      await env.cleanup()
    }
  })

  it('lists a module MCP tool while enabled and removes and rejects it when disabled or uninstalled', async () => {
    const env = await setupEnv({ hasUpdate: false, withManagedModules: true })
    try {
      const modDir = join(env.root, 'tools-probe')
      mkdirSync(modDir, { recursive: true })
      writeFileSync(join(modDir, 'manifest.json'), JSON.stringify({
        id: 'tools-probe',
        name: 'Probe Tool',
        category: 'tools',
        version: '0.1.0',
        entry: 'node index.mjs',
        contracts: ['lab.probe@1'],
        mcp: {
          tools: [{
            name: 'ping_sensor',
            description: 'Ping the dummy sensor',
            readOnlyHint: true,
            inputSchema: {
              type: 'object',
              properties: { board: { type: 'string' } },
              required: ['board'],
            },
          }],
        },
      }, null, 2))
      writeFileSync(join(modDir, 'index.mjs'), `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'mcp/call' && msg.params?.name === 'ping_sensor') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, board: msg.params.arguments?.board } }) + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n')
})
`)

      await env.service.installModule('user:troy', { localPath: modDir, mode: 'link' })
      const sid = await initSession(env.baseUrl, 'claude:mod')

      const listEnabled = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const enabledNames = (listEnabled.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(enabledNames).toContain('mod_tools_probe_ping_sensor')

      const callEnabled = await callTool(env.baseUrl, 3, 'mod_tools_probe_ping_sensor', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sid })
      expect(callEnabled.json.result.isError).toBeUndefined()
      expect(callEnabled.json.result.structuredContent).toEqual({ ok: true, board: 'k3_com260-slot1' })

      // Disable module -> tool disappears from tools/list and calls fail
      env.service.toggleModule('user:troy', 'tools-probe', false)

      const listDisabled = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const disabledNames = (listDisabled.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(disabledNames).not.toContain('mod_tools_probe_ping_sensor')

      const callDisabled = await callTool(env.baseUrl, 5, 'mod_tools_probe_ping_sensor', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sid })
      expect(callDisabled.json.result.isError).toBe(true)
      expect(callDisabled.json.result.content[0].text).toContain('[not-found]')

      // Re-enable then uninstall -> tool disappears from tools/list and calls fail
      env.service.toggleModule('user:troy', 'tools-probe', true)
      const listReenabled = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 6, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      expect((listReenabled.json.result.tools as Array<{ name: string }>).map(t => t.name)).toContain('mod_tools_probe_ping_sensor')

      env.service.uninstallModule('user:troy', 'tools-probe')

      const listUninstalled = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, { 'Mcp-Session-Id': sid })
      const uninstalledNames = (listUninstalled.json.result.tools as Array<{ name: string }>).map(t => t.name)
      expect(uninstalledNames).not.toContain('mod_tools_probe_ping_sensor')

      const callUninstalled = await callTool(env.baseUrl, 8, 'mod_tools_probe_ping_sensor', {
        board: 'k3_com260-slot1',
      }, { 'Mcp-Session-Id': sid })
      expect(callUninstalled.json.result.isError).toBe(true)
      expect(callUninstalled.json.result.content[0].text).toContain('[not-found]')
    } finally {
      await env.cleanup()
    }
  })

  it('never accepts user: holder from HTTP header, Unix-socket default caller, or stdio', async () => {
    const env = await setupEnv(false)
    try {
      // 1. HTTP X-Boards-Holder: user:troy falls back to agent:<owner>:<client>/<sid8>
      const sidHttp = await initSession(env.baseUrl, 'user:troy', 'my-agent')
      const listHttp = await callTool(env.baseUrl, 2, 'board_list', {}, { 'Mcp-Session-Id': sidHttp })
      expect(listHttp.json.result.structuredContent.you).toMatch(new RegExp(`^agent:${me}:my-agent/[0-9a-f]{8}$`))

      // 2. Unix socket without X-Boards-Holder (http.ts passes local user:<name>) falls back to agent:<owner>:<client>/<sid8>
      const unixPost = (payload: unknown, headers: Record<string, string> = {}) => new Promise<{ status: number, sessionId: string | null, json: any }>((resolveReq, rejectReq) => {
        const req = httpRequest({
          socketPath: env.socketPath,
          method: 'POST',
          path: '/mcp',
          headers: { 'Content-Type': 'application/json', ...headers },
        }, res => {
          const chunks: Buffer[] = []
          res.on('data', c => chunks.push(Buffer.from(c)))
          res.on('end', () => resolveReq({
            status: res.statusCode ?? 0,
            sessionId: typeof res.headers['mcp-session-id'] === 'string' ? res.headers['mcp-session-id'] : null,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          }))
        })
        req.on('error', rejectReq)
        req.end(JSON.stringify(payload))
      })

      const initUnix = await unixPost({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'unix-client' } },
      })
      expect(initUnix.status).toBe(200)
      const listUnix = await unixPost({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'board_list', arguments: {} },
      }, { 'Mcp-Session-Id': initUnix.sessionId! })
      expect(listUnix.json.result.structuredContent.you).toMatch(new RegExp(`^agent:${me}:unix-client/[0-9a-f]{8}$`))

      // 3. stdio passing user:alice falls back to agent:<owner>:<client>/<sid8>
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
        while (lines.length < count && Date.now() < deadline) await new Promise(r => setTimeout(r, 15))
        expect(lines.length).toBeGreaterThanOrEqual(count)
      }
      const done = runMcpStdio({ socketPath: env.socketPath, holder: 'user:alice', stdin, stdout, stderr })
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'stdio-u' } } }) + '\n')
      await waitLines(1)
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board_list', arguments: {} } }) + '\n')
      await waitLines(2)
      expect(JSON.parse(lines[1]!).result.structuredContent.you).toMatch(new RegExp(`^agent:${me}:stdio-u/[0-9a-f]{8}$`))
      stdin.end()
      await done
    } finally {
      await env.cleanup()
    }
  })

  it('selects stdio holder in priority order and rejects user: via --as or warns on BOARDS_HOLDER', () => {
    expect(resolveStdioHolder('codex:explicit', { USER: 'troy' }, 42)).toEqual({ holder: 'agent:troy:codex/explicit' })
    expect(resolveStdioHolder('agent:codex/explicit', { USER: 'troy' }, 42)).toEqual({ holder: 'agent:troy:codex/explicit' })
    expect(resolveStdioHolder('agent:lin:codex/explicit', { USER: 'troy' }, 42)).toEqual({ holder: 'agent:lin:codex/explicit' })

    expect(resolveStdioHolder('claude:explicit', {
      BOARDS_HOLDER: 'mcp:from-env',
      CLAUDE_CODE_SESSION_ID: 'sess-1',
      USER: 'troy',
    }, 42)).toEqual({ holder: 'agent:troy:claude/explicit' })

    expect(() => resolveStdioHolder('user:troy', { USER: 'troy' }, 42)).toThrow(/人类身份|user:/)
    expect(() => resolveStdioHolder(' user:troy ', { USER: 'troy' }, 42)).toThrow(/人类身份/)
    expect(() => resolveStdioHolder('gemini:x', { USER: 'troy' }, 42)).toThrow(/--as 持有人格式不对：gemini:x.*agent:<主人>:<客户端>\/<会话>/)

    const envRes = resolveStdioHolder(undefined, {
      BOARDS_HOLDER: 'agent:ci-bot',
      CLAUDE_CODE_SESSION_ID: 'sess-1',
      USER: 'troy',
    }, 42)
    expect(envRes).toEqual({ holder: 'agent:troy:ci-bot' })

    const userEnvToClaude = resolveStdioHolder(undefined, {
      BOARDS_HOLDER: 'user:troy',
      CLAUDE_CODE_SESSION_ID: 'sess-123',
      USER: 'troy',
    }, 42)
    expect(userEnvToClaude.holder).toBe('agent:troy:claude/sess-123')
    expect(userEnvToClaude.warning).toContain('BOARDS_HOLDER')

    const badEnv = resolveStdioHolder(undefined, { BOARDS_HOLDER: 'gemini:x', USER: 'troy' }, 42)
    expect(badEnv.holder).toBe('agent:troy:mcp/42')
    expect(badEnv.warning).toMatch(/BOARDS_HOLDER.*gemini:x/)

    const userEnvToFallback = resolveStdioHolder(undefined, {
      BOARDS_HOLDER: 'user:troy',
      USER: 'troy',
    }, 42)
    expect(userEnvToFallback.holder).toBe('agent:troy:mcp/42')
    expect(userEnvToFallback.warning).toContain('BOARDS_HOLDER')

    expect(resolveStdioHolder(undefined, { USER: 'troy' }, 99)).toEqual({ holder: 'agent:troy:mcp/99' })

    // Real CLI rejects `--as user:troy` at startup
    const cli = spawnSync(process.execPath, [resolve('dist/cli.js'), 'mcp', '--as', 'user:troy'], {
      encoding: 'utf8',
    })
    expect(cli.status).not.toBe(0)
    expect(cli.stderr).toMatch(/user:|人类身份/)
  })

  it('blocks /mcp on non-loopback HTTP listeners with 404 unless token is set, and enforces Bearer auth with 401', async () => {
    // 1. Without token: non-loopback /mcp -> 404, non-loopback /api/state -> 200, loopback /mcp -> 200
    const envNoToken = await setupEnv({ hasUpdate: false, hosts: ['127.0.0.2'] })
    try {
      const netBase = `http://127.0.0.2:${envNoToken.port}`
      const netMcp = await mcpPost(netBase, { jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(netMcp.status).toBe(404)

      const netApi = await fetch(`${netBase}/api/state`)
      expect(netApi.status).toBe(200)

      const loopMcp = await mcpPost(envNoToken.baseUrl, { jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(loopMcp.status).toBe(200)
    } finally {
      await envNoToken.cleanup()
    }

    // 2. With token: non-loopback /mcp requires Authorization: Bearer <token>
    const envToken = await setupEnv({ hasUpdate: false, hosts: ['127.0.0.2'], mcpToken: 'secret-mcp-token-123' })
    try {
      const netBase = `http://127.0.0.2:${envToken.port}`

      const noAuth = await mcpPost(netBase, { jsonrpc: '2.0', id: 1, method: 'ping' })
      expect(noAuth.status).toBe(401)

      const badAuth = await mcpPost(netBase, { jsonrpc: '2.0', id: 1, method: 'ping' }, {
        Authorization: 'Bearer wrong-token',
      })
      expect(badAuth.status).toBe(401)

      const okAuth = await mcpPost(netBase, { jsonrpc: '2.0', id: 1, method: 'ping' }, {
        Authorization: 'Bearer secret-mcp-token-123',
      })
      expect(okAuth.status).toBe(200)
      expect(okAuth.json.result).toEqual({})

      // Loopback still does not require token
      const loopMcp = await mcpPost(envToken.baseUrl, { jsonrpc: '2.0', id: 2, method: 'ping' })
      expect(loopMcp.status).toBe(200)
    } finally {
      await envToken.cleanup()
    }
  })

  it('withdraws queue entries and releases promoted queue leases on session end', async () => {
    const env = await setupEnv(false)
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')
      const sidB = await initSession(env.baseUrl, 'claude:b', 'session-b')
      const sidC = await initSession(env.baseUrl, 'claude:c', 'session-c')

      // A locks, B and C queue
      await callTool(env.baseUrl, 2, 'board_lock', { board: 'k3_com260-slot1', purpose: 'A work' }, { 'Mcp-Session-Id': sidA })
      const qB = await callTool(env.baseUrl, 3, 'board_queue', { board: 'k3_com260-slot1', purpose: 'B wait' }, { 'Mcp-Session-Id': sidB })
      expect(qB.json.result.structuredContent.queued.position).toBe(1)
      const qC = await callTool(env.baseUrl, 4, 'board_queue', { board: 'k3_com260-slot1', purpose: 'C wait' }, { 'Mcp-Session-Id': sidC })
      expect(qC.json.result.structuredContent.queued.position).toBe(2)

      // C ends while still in queue -> C is withdrawn
      await fetch(`${env.baseUrl}/mcp`, { method: 'DELETE', headers: { 'Mcp-Session-Id': sidC } })
      expect(env.service.detail('k3_com260-slot1').board.waiters.map(w => w.holder)).toEqual([`agent:${me}:claude/b`])

      // A unlocks -> B is promoted from its queue entry (B never called board_lock again so B has no stored token)
      await callTool(env.baseUrl, 5, 'board_unlock', { board: 'k3_com260-slot1' }, { 'Mcp-Session-Id': sidA })
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/b`)

      // B ends -> promoted lease is released and recorded with session-end reason
      await fetch(`${env.baseUrl}/mcp`, { method: 'DELETE', headers: { 'Mcp-Session-Id': sidB } })
      const detail = env.service.detail('k3_com260-slot1')
      expect(detail.board.lease).toBeNull()
      expect(detail.actions.some(a => a.actor === `agent:${me}:claude/b` && a.kind === 'unlock' && a.detail === MCP_SESSION_END_REASON)).toBe(true)
    } finally {
      await env.cleanup()
    }
  })

  it('releases held leases on session eviction and server close', async () => {
    const env = await setupEnv({ hasUpdate: false, mcpOptions: { maxSessions: 2 } })
    try {
      const sid1 = await initSession(env.baseUrl, 'claude:s1', 's1')
      await callTool(env.baseUrl, 2, 'board_lock', { board: 'k3_com260-slot1', purpose: 's1 hold' }, { 'Mcp-Session-Id': sid1 })
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/s1`)

      // Create 2 more sessions so s1 is evicted (maxSessions=2)
      const sid2 = await initSession(env.baseUrl, 'claude:s2', 's2')
      await initSession(env.baseUrl, 'claude:s3', 's3')
      expect(env.service.detail('k3_com260-slot1').board.lease).toBeNull()

      // Lock with s2 then close server -> lease is released before db.close()
      await callTool(env.baseUrl, 3, 'board_lock', { board: 'k3_com260-slot1', purpose: 's2 hold' }, { 'Mcp-Session-Id': sid2 })
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/s2`)

      await env.server.close()
      expect(env.service.detail('k3_com260-slot1').board.lease).toBeNull()
    } finally {
      env.service.modulesManager.stopAll()
      env.db.close()
    }
  })

  it('ends a Unix-socket session after SSE grace period when SSE closes, unless SSE reconnects', async () => {
    const env = await setupEnv({ hasUpdate: false, mcpOptions: { sseGraceMs: 80 } })
    try {
      const unixPost = (payload: unknown, headers: Record<string, string> = {}) => new Promise<{ status: number, sessionId: string | null, json: any }>((resolveReq, rejectReq) => {
        const req = httpRequest({
          socketPath: env.socketPath,
          method: 'POST',
          path: '/mcp',
          headers: { 'Content-Type': 'application/json', 'x-boards-holder': 'mcp:sse-test', ...headers },
        }, res => {
          const chunks: Buffer[] = []
          res.on('data', c => chunks.push(Buffer.from(c)))
          res.on('end', () => resolveReq({
            status: res.statusCode ?? 0,
            sessionId: typeof res.headers['mcp-session-id'] === 'string' ? res.headers['mcp-session-id'] : null,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          }))
        })
        req.on('error', rejectReq)
        req.end(JSON.stringify(payload))
      })

      const openUnixSse = (sid: string) => new Promise<{ close: () => void }>((resolveSse, rejectSse) => {
        const req = httpRequest({
          socketPath: env.socketPath,
          method: 'GET',
          path: '/mcp',
          headers: { Accept: 'text/event-stream', 'x-boards-holder': 'mcp:sse-test', 'Mcp-Session-Id': sid },
        }, res => {
          res.once('data', () => resolveSse({ close: () => req.destroy() }))
        })
        req.on('error', rejectSse)
        req.end()
      })

      const init = await unixPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
      const sid = init.sessionId!
      const sse1 = await openUnixSse(sid)

      await unixPost({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'board_lock', arguments: { board: 'k3_com260-slot1', purpose: 'sse grace test' } },
      }, { 'Mcp-Session-Id': sid })
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:mcp/sse-test`)

      // Close SSE and reconnect within grace period -> lease stays held
      sse1.close()
      await new Promise(r => setTimeout(r, 20))
      const sse2 = await openUnixSse(sid)
      await new Promise(r => setTimeout(r, 120))
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:mcp/sse-test`)

      // Close SSE and do NOT reconnect -> lease is released after grace period
      sse2.close()
      const deadline = Date.now() + 1000
      while (env.service.detail('k3_com260-slot1').board.lease !== null && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 15))
      }
      expect(env.service.detail('k3_com260-slot1').board.lease).toBeNull()
    } finally {
      await env.cleanup()
    }
  })

  it('caps board_lock wait=true, leaves queue on timeout with holder and purpose, and still aborts on client disconnect', async () => {
    const env = await setupEnv({ hasUpdate: false, mcpOptions: { lockWaitTimeoutMs: 60 } })
    try {
      const sidA = await initSession(env.baseUrl, 'claude:a', 'session-a')
      const sidB = await initSession(env.baseUrl, 'claude:b', 'session-b')

      // Check tool description mentions the 1-hour cap
      const toolsList = await mcpPost(env.baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'Mcp-Session-Id': sidA })
      const lockTool = (toolsList.json.result.tools as Array<{ name: string, description: string }>).find(t => t.name === 'board_lock')
      expect(lockTool?.description).toContain('1 hour')

      // A locks the board
      await callTool(env.baseUrl, 2, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'long kernel test',
      }, { 'Mcp-Session-Id': sidA })

      // B waits with wait=true -> times out after 60ms, leaves queue, gets Chinese error with holder & purpose
      const waitRes = await callTool(env.baseUrl, 3, 'board_lock', {
        board: 'k3_com260-slot1',
        purpose: 'waiting B',
        wait: true,
      }, { 'Mcp-Session-Id': sidB })
      expect(waitRes.json.result.isError).toBe(true)
      const errText = waitRes.json.result.content[0].text as string
      expect(errText).toContain('已退出队列')
      expect(errText).toContain(`agent:${me}:claude/a`)
      expect(errText).toContain('long kernel test')
      expect(env.service.detail('k3_com260-slot1').board.waiters).toHaveLength(0)

      // Client disconnect still aborts and leaves the queue
      const envLong = await setupEnv({ hasUpdate: false, mcpOptions: { lockWaitTimeoutMs: 10_000 } })
      try {
        const s1 = await initSession(envLong.baseUrl, 'claude:x', 'x')
        const s2 = await initSession(envLong.baseUrl, 'claude:y', 'y')
        await callTool(envLong.baseUrl, 2, 'board_lock', { board: 'k3_com260-slot1', purpose: 'hold' }, { 'Mcp-Session-Id': s1 })
        const ctrl = new AbortController()
        const waitPromise = fetch(`${envLong.baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s2 },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board_lock', arguments: { board: 'k3_com260-slot1', purpose: 'abort me', wait: true } } }),
          signal: ctrl.signal,
        }).catch(() => null)
        const d1 = Date.now() + 2000
        while (envLong.service.detail('k3_com260-slot1').board.waiters.length === 0 && Date.now() < d1) {
          await new Promise(r => setTimeout(r, 10))
        }
        expect(envLong.service.detail('k3_com260-slot1').board.waiters.map(w => w.holder)).toContain(`agent:${me}:claude/y`)
        ctrl.abort()
        await waitPromise
        const d2 = Date.now() + 2000
        while (envLong.service.detail('k3_com260-slot1').board.waiters.length > 0 && Date.now() < d2) {
          await new Promise(r => setTimeout(r, 10))
        }
        expect(envLong.service.detail('k3_com260-slot1').board.waiters).toHaveLength(0)
      } finally {
        await envLong.cleanup()
      }
    } finally {
      await env.cleanup()
    }
  })

  it('does not release another live session lease or shared queue entry when two sessions share a holder name', async () => {
    const env = await setupEnv({
      hasUpdate: false,
      extraBoards: [{
        slot: 2,
        name: 'k3_com260-slot2',
        serialPath: '/dev/serial/by-id/usb-k3-mcp-slot2',
        usbPath: '3-1.2',
      }],
    })
    try {
      const sidOther = await initSession(env.baseUrl, 'claude:other', 'other')
      const sidA = await initSession(env.baseUrl, 'claude:shared', 'session-a')
      const sidB = await initSession(env.baseUrl, 'claude:shared', 'session-b')

      // Other locks both boards; A queues on slot1, and both A and B queue on slot2
      await callTool(env.baseUrl, 2, 'board_lock', { board: 'k3_com260-slot1', purpose: 'other on slot1' }, { 'Mcp-Session-Id': sidOther })
      await callTool(env.baseUrl, 3, 'board_lock', { board: 'k3_com260-slot2', purpose: 'other on slot2' }, { 'Mcp-Session-Id': sidOther })

      const qA1 = await callTool(env.baseUrl, 4, 'board_queue', { board: 'k3_com260-slot1', purpose: 'A queued slot1' }, { 'Mcp-Session-Id': sidA })
      expect(qA1.json.result.structuredContent.queued.position).toBe(1)

      const qA2 = await callTool(env.baseUrl, 5, 'board_queue', { board: 'k3_com260-slot2', purpose: 'A queued slot2' }, { 'Mcp-Session-Id': sidA })
      expect(qA2.json.result.structuredContent.queued.position).toBe(1)
      const qB2 = await callTool(env.baseUrl, 6, 'board_queue', { board: 'k3_com260-slot2', purpose: 'B queued slot2' }, { 'Mcp-Session-Id': sidB })
      expect(qB2.json.result.structuredContent.queued.position).toBe(1)

      // Other unlocks slot1 -> claude:shared is promoted; B locks slot1 and holds its token
      await callTool(env.baseUrl, 7, 'board_unlock', { board: 'k3_com260-slot1' }, { 'Mcp-Session-Id': sidOther })
      const lockB1 = await callTool(env.baseUrl, 8, 'board_lock', { board: 'k3_com260-slot1', purpose: 'B using slot1' }, { 'Mcp-Session-Id': sidB })
      expect(lockB1.json.result.isError).toBeUndefined()
      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/shared`)

      // DELETE session A -> must NOT release B's lease on slot1 or withdraw B's shared queue entry on slot2
      const delA = await fetch(`${env.baseUrl}/mcp`, { method: 'DELETE', headers: { 'Mcp-Session-Id': sidA } })
      expect(delA.status).toBe(204)

      expect(env.service.detail('k3_com260-slot1').board.lease?.holder).toBe(`agent:${me}:claude/shared`)
      const resetB1 = await callTool(env.baseUrl, 9, 'board_reset', { board: 'k3_com260-slot1' }, { 'Mcp-Session-Id': sidB })
      expect(resetB1.json.result.isError).toBeUndefined()
      expect(resetB1.json.result.structuredContent.ok).toBe(true)

      expect(env.service.detail('k3_com260-slot2').board.waiters.map(w => w.holder)).toContain(`agent:${me}:claude/shared`)
    } finally {
      await env.cleanup()
    }
  })
})
