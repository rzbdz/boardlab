import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProcessProvider } from '../src/server/modules/process-provider.ts'
import type { ModuleManifest } from '../src/server/modules/types.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('module board-tool process lifecycle', () => {
  it('cancels a long-running tool and cleans up the child process', async () => {
    const root = mkdtempSync(join(tmpdir(), 'board-tools-'))
    roots.push(root)
    const entry = join(root, 'tool.mjs')
    mkdirSync(root, { recursive: true })
    writeFileSync(entry, `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'lab.run@1/execute') setTimeout(() => {}, 60_000)
})
`)
    const manifest: ModuleManifest = {
      id: 'board-tools', name: 'Board tools', category: 'tools', version: '0.1.0', entry: `node ${entry}`,
      contracts: ['lab.run@1'], mcp: { tools: [{ name: 'run_tool', description: 'Run a board tool', requiresLock: true }] },
    }
    const provider = new ProcessProvider(manifest, root)
    const controller = new AbortController()
    provider.start()
    const childPid = provider.pid!
    const call = provider.call({
      target: 'board-1', contract: 'lab.run@1', method: 'execute', input: {},
      caller: { holder: 'user:troy' }, config: {}, lease: { holder: 'user:troy', purpose: 'tool' }, signal: controller.signal,
    })
    controller.abort()
    await expect(call).rejects.toThrow(/取消/)
    provider.stop()
    expect(provider.running).toBe(false)
    await expect.poll(() => { try { process.kill(childPid, 0); return true } catch { return false } }).toBe(false)
  })
})
