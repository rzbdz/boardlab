import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProcessProvider } from '../src/server/modules/process-provider.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

// Never answers `lab.run@1/execute`; records the ids of the requests it got and of the cancellations, and reports
// them with its pid on `action/seen`.
const SLOW_MODULE = `
import { createInterface } from 'node:readline'
const requested = []
const cancelled = []
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'lab.run@1/execute') requested.push(message.id)
  else if (message.method === '$/cancelRequest') cancelled.push(message.params.id)
  else if (message.method === 'action/seen') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { pid: process.pid, requested, cancelled } }) + '\\n')
  }
})
`

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('module call cancellation', () => {
  it('rejects a cancelled call, tells the module which request was cancelled and keeps the process until it is stopped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'module-cancel-'))
    roots.push(root)
    writeFileSync(join(root, 'index.mjs'), SLOW_MODULE)
    const manifest: ModuleManifest = {
      id: 'slow-tool', name: 'Slow tool', category: 'tools', version: '0.1.0', entry: `${process.execPath} index.mjs`, contracts: ['lab.run@1'],
    }
    const provider = new ProcessProvider(manifest, root)
    cleanups.push(() => provider.stop())
    provider.start()
    const pid = provider.pid

    const controller = new AbortController()
    const call = provider.call({
      target: 'board-1', contract: 'lab.run@1', method: 'execute', input: {},
      caller: { holder: 'user:troy' }, config: {}, lease: { holder: 'user:troy', purpose: 'tool' }, signal: controller.signal,
    })
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'KernelError', code: 'cancelled', message: '调用已取消' })

    const seen = await provider.customAction('seen') as { pid: number, requested: number[], cancelled: number[] }
    expect(seen.requested).toHaveLength(1)
    expect(seen.cancelled).toEqual(seen.requested)
    expect(seen.pid).toBe(pid)
    expect(provider.running).toBe(true)

    // Stopping lets go of the process at once, before it has exited.
    const stopped = provider.stop()
    expect(provider.pid).toBeNull()
    expect(provider.running).toBe(false)
    await stopped
    expect(() => process.kill(pid!, 0)).toThrow()
  }, 20_000)
})
