/**
 * Adapter that runs a provider in a child process communicating via JSON-RPC 2.0 over stdio line-by-line.
 * Isolates faults: process crash or exit does not bring down the kernel or boardd.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { KernelError } from '../../kernel/errors.ts'
import type { Provider, ProviderCall } from '../../kernel/provider.ts'
import type { JsonRpcRequest, JsonRpcResponse, ModuleManifest } from './types.ts'

export class ProcessProvider implements Provider {
  readonly id: string
  readonly title: string
  readonly contracts: string[]
  private process: ChildProcess | null = null
  private nextId = 1
  private pending = new Map<string | number, { resolve: (res: unknown) => void, reject: (err: Error) => void, timer: NodeJS.Timeout }>()
  private stopped = false
  private readonly onNotification?: (method: string, params: Record<string, unknown>) => void

  constructor(
    readonly manifest: ModuleManifest,
    private readonly dir: string,
    private readonly env: Record<string, string> = {},
    options: { onNotification?: (method: string, params: Record<string, unknown>) => void } = {},
  ) {
    this.id = manifest.id
    this.title = manifest.name
    this.contracts = [...manifest.contracts]
    this.onNotification = options.onNotification
  }

  get running(): boolean {
    return this.process !== null && !this.process.killed && this.process.exitCode === null
  }

  get pid(): number | null {
    return this.process?.pid ?? null
  }

  start(): void {
    if (this.running) return
    this.stopped = false
    const args = this.manifest.entry.split(/\s+/)
    const command = args[0]!
    const cmdArgs = args.slice(1)

    const child = spawn(command, cmdArgs, {
      cwd: this.dir,
      env: { ...process.env, ...this.env, MODULE_ID: this.id, MODULE_DIR: this.dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.process = child

    child.stdin!.on('error', (err) => {
      if (this.process !== child) return
      // A broken request pipe can fail while the child is still alive.
      this.process = null
      this.rejectPending(new KernelError('failed', `模块进程无法接收请求（${err.message}）`))
      this.terminate(child)
    })

    const readline = createInterface({ input: child.stdout! })
    readline.on('line', (line: string) => {
      if (this.process !== child) return
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse & { method?: string, params?: Record<string, unknown> }
        if (msg.jsonrpc === '2.0' && msg.id !== undefined) {
          const handler = this.pending.get(msg.id)
          if (handler) {
            clearTimeout(handler.timer)
            this.pending.delete(msg.id)
            if (msg.error) {
              handler.reject(new KernelError('failed', msg.error.message || '模块调用失败'))
            } else {
              handler.resolve(msg.result)
            }
          }
        } else if (msg.jsonrpc === '2.0' && typeof msg.method === 'string' && msg.id === undefined) {
          this.onNotification?.(msg.method, msg.params ?? {})
        }
      } catch {
        // Non-JSON stdout lines ignored
      }
    })

    child.stderr?.on('data', (data: Buffer) => {
      // Stderr can be logged for debugging if needed
    })

    child.on('exit', (code, signal) => {
      if (this.process !== child) return
      this.process = null
      this.rejectPending(new KernelError('failed', `模块进程已退出（code=${code}, signal=${signal}）`))
    })

    child.on('error', (err) => {
      if (this.process !== child) return
      this.rejectPending(err)
    })
  }

  stop(): void {
    this.stopped = true
    const child = this.process
    this.process = null
    if (child) this.terminate(child)
    this.rejectPending(new KernelError('cancelled', '模块已停止'))
  }

  private terminate(child: ChildProcess): void {
    child.kill('SIGTERM')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 2000).unref()
  }

  private rejectPending(err: Error): void {
    for (const req of this.pending.values()) {
      clearTimeout(req.timer)
      req.reject(err)
    }
    this.pending.clear()
  }

  async call(call: ProviderCall): Promise<unknown> {
    if (!this.running) {
      if (!this.stopped) {
        this.start()
      } else {
        throw new KernelError('failed', `模块 ${this.id} 未运行`)
      }
    }

    const id = this.nextId++
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method: `${call.contract}/${call.method}`,
      params: {
        target: call.target,
        contract: call.contract,
        method: call.method,
        input: call.input,
        caller: call.caller,
        config: call.config,
        lease: call.lease,
      },
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new KernelError('failed', `模块 ${this.id} 调用超时`))
      }, 30_000)

      if (call.signal) {
        call.signal.addEventListener('abort', () => {
          if (this.pending.has(id)) {
            clearTimeout(timer)
            this.pending.delete(id)
            // Optionally send cancellation notification to process
            this.sendNotification('$/cancelRequest', { id })
            reject(new KernelError('cancelled', '调用已取消'))
          }
        }, { once: true })
      }

      this.pending.set(id, { resolve, reject, timer })
      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n')
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  async customAction(action: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.running) {
      if (!this.stopped) this.start()
      else throw new KernelError('failed', `模块 ${this.id} 未运行`)
    }
    const id = this.nextId++
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method: `action/${action}`,
      params,
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new KernelError('failed', `模块动作 ${action} 超时`))
      }, 30_000)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n')
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  async callMcpTool(
    name: string,
    params: {
      arguments: Record<string, unknown>
      caller: { holder: string }
      config: Record<string, unknown>
      lease: { holder: string, purpose: string } | null
    },
  ): Promise<unknown> {
    if (!this.running) {
      if (!this.stopped) this.start()
      else throw new KernelError('failed', `模块 ${this.id} 未运行`)
    }
    const id = this.nextId++
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method: 'mcp/call',
      params: { name, ...params },
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new KernelError('failed', `模块 MCP 工具 ${name} 调用超时`))
      }, 30_000)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n')
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.sendNotification(method, params)
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.running) return
    try {
      this.process!.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
    } catch {}
  }
}
