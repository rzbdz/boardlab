import { BoardError } from '../../service.ts'
import { asOptionalBoolean, asString, toolOk } from '../args.ts'
import {
  callerFor,
  forgetQueued,
  forgetToken,
  MCP_SESSION_END_REASON,
  rememberQueued,
  rememberToken,
} from '../sessions.ts'
import type { McpToolEntry } from '../types.ts'

export const DEFAULT_LOCK_WAIT_TIMEOUT_MS = 60 * 60 * 1000

function formatWaitCap(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000} 小时`
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} 分钟`
  return `${ms} ms`
}

export const leaseTools: McpToolEntry[] = [
  {
    definition: {
      name: 'board_lock',
      description: 'Acquire an exclusive lease on a board. Lease tokens are saved automatically in this MCP session for subsequent control calls. When wait=true, waiting in the queue is capped at 1 hour; on timeout it leaves the queue and returns an error. Always call board_unlock when finished.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name to lock' },
          purpose: { type: 'string', description: 'Clear human-readable reason for locking the board' },
          wait: { type: 'boolean', description: 'If true and the board is busy, wait in the FIFO queue until the lock is granted (capped at 1 hour; leaves queue on timeout; default false)' },
        },
        required: ['board', 'purpose'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const purpose = asString(args.purpose, 'purpose')
      const wait = asOptionalBoolean(args.wait) ?? false

      let result
      if (!wait) {
        result = await ctx.service.lock(board, ctx.session.holder, purpose, {
          queue: 'none',
          signal: ctx.signal,
        })
      } else {
        const timeoutMs = ctx.lockWaitTimeoutMs ?? DEFAULT_LOCK_WAIT_TIMEOUT_MS
        const waitAbort = new AbortController()
        let timedOut = false
        const onClientAbort = () => waitAbort.abort()
        if (ctx.signal?.aborted) {
          waitAbort.abort()
        } else {
          ctx.signal?.addEventListener('abort', onClientAbort, { once: true })
        }
        const timer = setTimeout(() => {
          timedOut = true
          waitAbort.abort()
        }, timeoutMs)
        timer.unref()
        rememberQueued(ctx.session, board)
        try {
          result = await ctx.service.lock(board, ctx.session.holder, purpose, {
            queue: 'wait',
            signal: waitAbort.signal,
          })
        } catch (err) {
          if (timedOut) {
            let currentInfo = ''
            try {
              const lease = ctx.service.detail(board).board.lease
              if (lease) currentInfo = `（当前持有人：${lease.holder}，用途：${lease.purpose}）`
            } catch {}
            throw new BoardError('locked', `排队超过 ${formatWaitCap(timeoutMs)}，已退出队列${currentInfo}`)
          }
          throw err
        } finally {
          clearTimeout(timer)
          ctx.signal?.removeEventListener('abort', onClientAbort)
          forgetQueued(ctx.session, board)
        }
      }

      if (result.token) {
        if (ctx.session.ended) {
          await ctx.service.unlockTarget(board, { holder: ctx.session.holder, token: result.token }, MCP_SESSION_END_REASON).catch(() => {})
          throw new BoardError('locked', 'MCP 会话已结束')
        }
        rememberToken(ctx.session, board, result.token)
      }
      return toolOk({
        board,
        holder: ctx.session.holder,
        lease: result.lease,
        gateToken: result.gateToken,
        note: 'Lease token stored automatically in this MCP session. Remember to call board_unlock when finished.',
      })
    },
  },
  {
    definition: {
      name: 'board_queue',
      description: 'Join the FIFO waiting queue for a busy board without blocking. If the board is free, acquires the lock immediately.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          purpose: { type: 'string', description: 'Purpose for using the board' },
        },
        required: ['board', 'purpose'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const purpose = asString(args.purpose, 'purpose')
      const result = await ctx.service.lock(board, ctx.session.holder, purpose, {
        queue: 'join',
        signal: ctx.signal,
      })
      if (result.token) {
        if (ctx.session.ended) {
          await ctx.service.unlockTarget(board, { holder: ctx.session.holder, token: result.token }, MCP_SESSION_END_REASON).catch(() => {})
          throw new BoardError('locked', 'MCP 会话已结束')
        }
        rememberToken(ctx.session, board, result.token)
      } else if (result.queued) {
        if (ctx.session.ended) {
          await ctx.service.unqueueTarget(board, ctx.session.holder).catch(() => {})
          throw new BoardError('locked', 'MCP 会话已结束')
        }
        rememberQueued(ctx.session, board)
      }
      return toolOk({
        board,
        holder: ctx.session.holder,
        acquired: Boolean(result.lease),
        lease: result.lease,
        queued: result.queued,
      })
    },
  },
  {
    definition: {
      name: 'board_unqueue',
      description: 'Leave the waiting queue for a board.',
      inputSchema: {
        type: 'object',
        properties: { board: { type: 'string', description: 'Board name' } },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      await ctx.service.unqueueTarget(board, ctx.session.holder)
      forgetQueued(ctx.session, board)
      return toolOk({ ok: true, board })
    },
  },
  {
    definition: {
      name: 'board_unlock',
      description: 'Release your held lease on a board so others or queued waiters can use it.',
      inputSchema: {
        type: 'object',
        properties: { board: { type: 'string', description: 'Board name to unlock' } },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      await ctx.service.unlockTarget(board, callerFor(ctx.session, board))
      forgetToken(ctx.session, board)
      forgetQueued(ctx.session, board)
      return toolOk({ ok: true, board })
    },
  },
]
