import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach } from 'vitest'
import { openDatabase } from '../../src/server/db.ts'
import { serve } from '../../src/server/http.ts'
import type { BoardMcpServerOptions } from '../../src/server/mcp/types.ts'
import { BoardService } from '../../src/server/service.ts'
import type { UpdateDriver } from '../../src/server/updates.ts'
import { Bench, type BenchSlotWiring } from '../fakes/bench.ts'

const cleanupDirs: string[] = []
afterEach(() => {
  while (cleanupDirs.length) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

export function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-test-'))
  cleanupDirs.push(dir)
  return dir
}

export function makeUpdateDriver(hasUpdate: boolean): UpdateDriver {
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

export interface ExtraBoardConfig {
  slot: number
  name: string
  serialPath: string
  usbPath: string
  usbId?: string
  product?: string
}

export interface SetupEnvOptions {
  hasUpdate?: boolean
  extraBoards?: ExtraBoardConfig[]
  withManagedModules?: boolean
  hosts?: string[]
  mcpToken?: string
  mcpOptions?: BoardMcpServerOptions
}

let nextPort = 39600 + ((process.pid * 97 + Math.floor(Math.random() * 4000)) % 8000)

export async function setupEnv(hasUpdateOrOptions: boolean | SetupEnvOptions = true) {
  const options: SetupEnvOptions = typeof hasUpdateOrOptions === 'boolean'
    ? { hasUpdate: hasUpdateOrOptions }
    : hasUpdateOrOptions
  const hasUpdate = options.hasUpdate ?? true
  const extraBoards = options.extraBoards ?? []

  const root = makeTempDir()
  const db = openDatabase(join(root, 'boards.sqlite'))

  const wiring: BenchSlotWiring[] = [
    {
      slot: 1,
      serial: ['/dev/serial/by-id/usb-k3-mcp-slot1'],
      usb: [{ path: '3-1.1', usbId: '361c:1001', product: 'k3_com260', serial: '/dev/serial/by-id/usb-k3-mcp-slot1' }],
    },
    ...extraBoards.map(b => ({
      slot: b.slot,
      serial: [b.serialPath],
      usb: [{ path: b.usbPath, usbId: b.usbId ?? '361c:1001', product: b.product ?? 'k3_com260', serial: b.serialPath }],
    })),
  ]

  const defaultNames: Array<[string, string]> = [
    ['/dev/serial/by-id/usb-k3-mcp-slot1', 'k3_com260-slot1'],
    ...extraBoards.map((b): [string, string] => [b.serialPath, b.name]),
  ]

  const bench = new Bench(wiring, {
    defaultNames,
    consoleHistory: () => ['U-Boot 2025.04', '=> '],
    resetLog: () => 'U-Boot reset ok\r\n=> ',
  })

  const service = new BoardService({
    ...bench.options(db),
    modulesDir: null,
    ...(options.withManagedModules ? { managedModulesDir: join(root, 'modules') } : {}),
    bootTiming: { firstMs: 0, laterMs: 0, waitMs: 5, pollMs: 1, fastbootSettleMs: 0 },
    scanTiming: { windowMs: 10, quietMs: 5, settleMaxMs: 40, minorMs: 10, rounds: 1 },
    updateDriver: makeUpdateDriver(hasUpdate),
  })

  if (options.withManagedModules) {
    const emptyReg = join(root, 'empty.json')
    writeFileSync(emptyReg, JSON.stringify({ schemaVersion: 1, name: 'Empty', updatedAt: new Date().toISOString(), modules: [] }))
    db.prepare(`UPDATE module_sources SET enabled=0, url=? WHERE id='official'`).run(pathToFileURL(emptyReg).href)
  }

  if (!options.withManagedModules) {
    service.saveSlot('user:troy', {
      slot: 1,
      module: 'fake-script',
      label: 'Slot 1',
      config: {
        resetScript: '#!/bin/sh\necho reset',
        fastbootScript: '#!/bin/sh\necho fastboot',
      },
    })
  }
  service.addBoard('user:troy', {
    name: 'k3_com260-slot1',
    ...(options.withManagedModules ? {} : { slot: 1 }),
    product: 'k3_com260',
    chips: [{
      die: 'die0',
      serialPath: '/dev/serial/by-id/usb-k3-mcp-slot1',
      alias: 'k3_com260-slot1',
      downloadUsbPath: '3-1.1',
      usbId: '361c:1001',
    }],
  })

  for (const b of extraBoards) {
    if (!options.withManagedModules) {
      service.saveSlot('user:troy', {
        slot: b.slot,
        module: 'fake-script',
        label: `Slot ${b.slot}`,
        config: {
          resetScript: '#!/bin/sh\necho reset',
          fastbootScript: '#!/bin/sh\necho fastboot',
        },
      })
    }
    service.addBoard('user:troy', {
      name: b.name,
      ...(options.withManagedModules ? {} : { slot: b.slot }),
      product: b.product ?? 'k3_com260',
      chips: [{
        die: 'die0',
        serialPath: b.serialPath,
        alias: b.name,
        downloadUsbPath: b.usbPath,
        usbId: b.usbId ?? '361c:1001',
      }],
    })
  }

  await service.checkBoardlabUpdateQuiet()

  const port = nextPort++
  const socketPath = join(root, 'boardd.sock')
  const server = await serve(service, {
    port,
    hosts: options.hosts,
    socketPath,
    uiDir: null,
    mcpToken: options.mcpToken,
    mcpOptions: options.mcpOptions,
  })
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

export async function mcpPost(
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
