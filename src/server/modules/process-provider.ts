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
  /** Calls waiting for the module's answer; `caller` is the holder a contract or MCP tool call carries. */
  private pending = new Map<string | number, { resolve: (res: unknown) => void, reject: (err: Error) => void, timer: NodeJS.Timeout, caller?: string }>()
  private stopped = false
  private readonly onNotification?: (method: string, params: Record<string, unknown>) => void
  private readonly onRequest?: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown
  private readonly onExit?: () => void
  private readonly onStart?: () => void
  private readonly onRecover?: () => void
  private exited: Promise<void> = Promise.resolve()
  private failure: string | null = null

  constructor(
    readonly manifest: ModuleManifest,
    private readonly dir: string,
    private readonly env: Record<string, string> = {},
    options: {
      onNotification?: (method: string, params: Record<string, unknown>) => void
      onRequest?: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown
      /** The process ended or could not be started without being stopped; `lastFailure` says why. */
      onExit?: () => void
      onStart?: () => void
      /** A process is running again after an unexpected end. */
      onRecover?: () => void
    } = {},
  ) {
    this.id = manifest.id
    this.title = manifest.name
    this.contracts = [...manifest.contracts]
    this.onNotification = options.onNotification
    this.onRequest = options.onRequest
    this.onExit = options.onExit
    this.onStart = options.onStart
    this.onRecover = options.onRecover
  }

  /** Why the last process ended or could not be started without being stopped; null once one runs again or after stop(). */
  get lastFailure(): string | null {
    return this.failure
  }

  get running(): boolean {
    return this.process !== null && !this.process.killed && this.process.exitCode === null
  }

  get pid(): number | null {
    return this.process?.pid ?? null
  }

  /** Whether `holder` has a contract or MCP tool call to this module that has not been answered yet. */
  hasCallFrom(holder: string): boolean {
    for (const call of this.pending.values()) if (call.caller === holder) return true
    return false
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

    // Each write reports its own failure, so consume stream errors here.
    child.stdin?.on('error', () => {})

    this.process = child

    child.once('spawn', () => {
      if (this.process !== child || this.failure === null) return
      this.failure = null
      this.onRecover?.()
    })

    const readline = createInterface({ input: child.stdout! })
    readline.on('line', (line: string) => {
      if (this.process !== child) return
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse & { method?: string, params?: Record<string, unknown> }
        if (msg.jsonrpc === '2.0' && msg.id !== undefined && typeof msg.method === 'string') {
          void this.handleRequest(child, msg.id, msg.method, msg.params ?? {})
        } else if (msg.jsonrpc === '2.0' && msg.id !== undefined) {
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
      this.failure = `模块 ${this.id} 的进程意外退出（${signal ? `信号 ${signal}` : `退出码 ${code}`}）。`
      const err = new KernelError('failed', `模块进程已退出（code=${code}, signal=${signal}）`)
      for (const [id, req] of this.pending.entries()) {
        clearTimeout(req.timer)
        req.reject(err)
      }
      this.pending.clear()
      this.onExit?.()
    })

    child.on('error', (err) => {
      if (this.process !== child) return
      if (child.pid === undefined) {
        // The command could not be started at all: no 'exit' follows, so end it here and let the next call try again.
        this.process = null
        const code = (err as NodeJS.ErrnoException).code ?? err.message
        const failure = new KernelError('failed', `无法启动模块 ${this.id} 的命令 ${command}（${code}）：请检查 manifest 中的 entry 以及该命令是否存在、可执行。`)
        this.failure = failure.message
        for (const [, req] of this.pending.entries()) {
          clearTimeout(req.timer)
          req.reject(failure)
        }
        this.pending.clear()
        this.onExit?.()
        return
      }
      for (const [id, req] of this.pending.entries()) {
        clearTimeout(req.timer)
        req.reject(err)
      }
      this.pending.clear()
    })
    this.onStart?.()
  }

  private async handleRequest(child: ChildProcess, id: string | number, method: string, params: Record<string, unknown>): Promise<void> {
    try {
      if (!this.onRequest) throw new Error(`boardd 不接受此模块的请求 ${method}：请改用 boardd 为模块提供的接口。`)
      const result = await this.onRequest(method, params)
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
    } catch (error) {
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }) + '\n')
    }
  }

  /** Stops the process; the promise resolves once it has exited, which is at most about 2 s after SIGTERM. */
  stop(): Promise<void> {
    this.stopped = true
    this.failure = null
    const child = this.process
    if (child) {
      this.process = null
      this.exited = terminate(child)
    }
    for (const [, req] of this.pending.entries()) {
      clearTimeout(req.timer)
      req.reject(new KernelError('cancelled', '模块已停止'))
    }
    this.pending.clear()
    return this.exited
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

      this.pending.set(id, { resolve, reject, timer, caller: call.caller.holder })
      this.writeRequest(id, request)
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
      this.writeRequest(id, request)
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
    signal?: AbortSignal,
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
      // The agent gave up waiting (its connection closed): stop waiting and tell the module, which decides what to keep.
      signal?.addEventListener('abort', () => {
        if (!this.pending.has(id)) return
        clearTimeout(timer)
        this.pending.delete(id)
        this.sendNotification('$/cancelRequest', { id })
        reject(new KernelError('cancelled', '调用已取消'))
      }, { once: true })
      this.pending.set(id, { resolve, reject, timer, caller: params.caller.holder })
      this.writeRequest(id, request)
    })
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.sendNotification(method, params)
  }

  notifyBestEffort(method: string, params: Record<string, unknown>, maxBytes = 64 * 1024): boolean {
    if (!this.running) return false
    const message = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'
    const bytes = Buffer.byteLength(message)
    const stream = this.process?.stdin
    if (!stream || stream.destroyed || bytes > maxBytes || stream.writableLength + bytes > maxBytes * 4) return false
    try { return stream.write(message) } catch { return false }
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.running) return
    this.write({ jsonrpc: '2.0', method, params })
  }

  private writeRequest(id: number, request: JsonRpcRequest): void {
    this.write(request, err => {
      const pending = this.pending.get(id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(new KernelError('failed', `向模块 ${this.id} 发送请求失败：${err.message}`))
    })
  }

  private write(message: JsonRpcRequest | { jsonrpc: '2.0', method: string, params?: Record<string, unknown> }, onFailure?: (error: Error) => void): void {
    // A child without a pid failed to spawn; its 'error' event rejects the pending requests with the reason.
    if (this.process && this.process.pid === undefined) return
    const stdin = this.process?.stdin
    if (!stdin) {
      onFailure?.(new Error('模块进程未运行'))
      return
    }
    try {
      stdin.write(JSON.stringify(message) + '\n', error => {
        if (error) onFailure?.(error)
      })
    } catch (error) {
      onFailure?.(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

function terminate(child: ChildProcess): Promise<void> {
  // A child that failed to spawn has no pid and never emits 'exit'.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const kill = setTimeout(() => child.kill('SIGKILL'), 2000)
    kill.unref()
    child.once('exit', () => {
      clearTimeout(kill)
      resolve()
    })
    child.kill('SIGTERM')
  })
}
