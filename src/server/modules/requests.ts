/** `module.request-answer@1`: durable questions from a module to a person, and their answers. */
import type { DatabaseSync } from 'node:sqlite'
import { contractFor } from '../../contracts/index.ts'
import { validate } from '../../contracts/schema.ts'
import { isHolder, isPerson } from '../../shared/holder.ts'
import type { ModuleRequest } from '../../shared/types.ts'
import { BoardError } from '../errors.ts'
import { ModuleRequestStore } from './request-store.ts'

export const MODULE_REQUEST_CONTRACT = 'module.request-answer@1'

export interface ModuleRequestCallbacks {
  /** Tells the requesting module (and anything watching boards) that a request changed. */
  notify: (moduleId: string, request: ModuleRequest) => void
  /** Tells listeners that a collection changed without a single request notification. */
  changed: () => void
  /** Records an answer, a person's cancellation or a withdrawal through the module in the history. */
  audit: (event: ModuleRequestAudit) => void
}

/** `withdraw` is a module cancelling its own request; its actor is the requester when there is one. */
export interface ModuleRequestAudit { action: 'answer' | 'cancel' | 'withdraw', actor: string, request: ModuleRequest }

export class ModuleRequestBroker {
  readonly store: ModuleRequestStore
  private expiryTimer: NodeJS.Timeout | null = null
  private expiryError: string | null = null

  constructor(db: DatabaseSync, private readonly callbacks: ModuleRequestCallbacks) {
    this.store = new ModuleRequestStore(db)
  }

  /** Starts the timer that expires pending requests whose deadline passed. */
  start(): void {
    if (this.expiryTimer) return
    // A failing expiry must not end boardd: the timer runs outside any request, so an error here would be uncaught.
    this.expiryTimer = setInterval(() => {
      try {
        this.expire()
        this.expiryError = null
      } catch (error) {
        const message = (error as Error).message
        if (message !== this.expiryError) console.error(`Failed to expire module requests: ${message}`)
        this.expiryError = message
      }
    }, 1000)
    this.expiryTimer.unref()
  }

  stop(): void {
    if (this.expiryTimer) clearInterval(this.expiryTimer)
    this.expiryTimer = null
  }

  /**
   * Handles a module's `module.request-answer@1/<action>` JSON-RPC request. `inCall` tells whether a holder has a call to
   * this module in progress; only such a holder may be named as the requester, so a module cannot speak for anybody else.
   */
  handleModuleRequest(moduleId: string, action: string, params: Record<string, unknown>, allowed: boolean, inCall: (holder: string) => boolean = () => false): unknown {
    if (!allowed) {
      throw new BoardError('forbidden', `模块 ${moduleId} 无权使用 ${MODULE_REQUEST_CONTRACT}：请确认模块已启用，并在 manifest 的 contracts 中声明 ${MODULE_REQUEST_CONTRACT}。`)
    }
    if (!['create', 'read', 'cancel'].includes(action)) {
      throw new BoardError('invalid', `boardd 不支持模块请求 ${MODULE_REQUEST_CONTRACT}/${action}：人工请求只支持 create、read 和 cancel。`)
    }
    const input = params.input && typeof params.input === 'object' ? params.input as Record<string, unknown> : {}
    const errors = validate(contractFor(MODULE_REQUEST_CONTRACT).methods[action]!.input!, input)
    if (errors.length) throw new BoardError('invalid', errors.map(error => `${error.path} ${error.message}`).join('，'))
    this.expire()
    if (action === 'create') {
      const requester = typeof input.requester === 'string' ? input.requester : null
      if (requester !== null && (!isHolder(requester) || !inCall(requester))) {
        throw new BoardError('forbidden', `模块 ${moduleId} 不能以 ${requester} 的名义提问：requester 只能是正在调用该模块的持有人（本次调用的 caller.holder），否则请省略 requester。`)
      }
      const request = this.store.create(moduleId, {
        requester,
        prompt: String(input.prompt),
        ...(Array.isArray(input.choices) ? { choices: input.choices as string[] } : {}),
        ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {}),
      })
      this.callbacks.notify(moduleId, request)
      return request
    }
    if (action === 'read') return this.store.read(moduleId, String(input.id))
    const request = this.store.cancel(String(input.id), moduleId)
    if (request) {
      this.callbacks.notify(moduleId, request)
      if (request.status === 'cancelled') this.callbacks.audit({ action: 'withdraw', actor: request.requester ?? moduleId, request })
    }
    return request
  }

  /** Expires requests whose deadline passed and notifies their modules. */
  expire(): void {
    for (const request of this.store.expire()) this.callbacks.notify(request.moduleId, request)
  }

  pending(actor: string): ModuleRequest[] {
    if (!isPerson(actor)) throw new BoardError('forbidden', '只有人类用户可以查看模块请求')
    this.expire()
    return this.store.pending()
  }

  answer(actor: string, id: string, answer: string): ModuleRequest {
    if (!isPerson(actor)) throw new BoardError('forbidden', '只有人类用户可以回答模块请求')
    if (validate(contractFor(MODULE_REQUEST_CONTRACT).methods.answer!.input!, { id, answer }).length) {
      throw new BoardError('invalid', '回答参数无效')
    }
    const request = this.store.answer(id, answer, actor)
    this.callbacks.notify(request.moduleId, request)
    this.callbacks.audit({ action: 'answer', actor, request })
    return request
  }

  cancelAsUser(actor: string, id: string): ModuleRequest {
    if (!isPerson(actor)) throw new BoardError('forbidden', '只有人类用户可以取消模块请求')
    const request = this.store.cancelByUser(id, actor)
    this.callbacks.notify(request.moduleId, request)
    this.callbacks.audit({ action: 'cancel', actor, request })
    return request
  }

  /** Cancels a module's pending requests when it is disabled, so nobody answers a question nobody reads. */
  disableModule(moduleId: string): void {
    if (this.store.cancelPending(moduleId).length) this.callbacks.changed()
  }

  /** Deletes a module's requests when it is uninstalled. */
  uninstallModule(moduleId: string): void {
    if (this.store.deleteModule(moduleId)) this.callbacks.changed()
  }
}
