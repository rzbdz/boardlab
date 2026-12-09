import { BoardError } from '../../service.ts'
import { asOptionalBoolean, asString, asStringArray, toolOk } from '../args.ts'
import type { McpToolEntry } from '../types.ts'

export const scanTools: McpToolEntry[] = [
  {
    definition: {
      name: 'board_scan',
      description: 'Start a hardware scan across slots/boards to discover serial ports, download ports, and board models. Refused if ANY board currently holds a lease.',
      inputSchema: {
        type: 'object',
        properties: {
          slots: { type: 'array', items: { type: 'number' }, description: 'Optional slot numbers to scan (omit to scan all)' },
          boards: { type: 'array', items: { type: 'string' }, description: 'Optional board names to scan' },
          confirmed: { type: 'boolean', description: 'Must be true to confirm disrupting idle slots during scan' },
          wait: { type: 'boolean', description: 'Wait until scan finishes before returning (default true)' },
        },
        required: ['confirmed'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const confirmed = asOptionalBoolean(args.confirmed) === true
      const slots = Array.isArray(args.slots) ? args.slots.map(Number).filter(Number.isInteger) : undefined
      const boards = Array.isArray(args.boards) ? args.boards.map(String).filter(Boolean) : undefined
      const wait = asOptionalBoolean(args.wait) ?? true
      let scan = await ctx.service.startScan(ctx.session.holder, { slots, boards, confirmed })
      if (wait) {
        while (scan.status === 'running') {
          if (ctx.signal?.aborted) break
          await new Promise(resolve => setTimeout(resolve, 250))
          scan = ctx.service.scan(scan.id)
        }
      }
      return toolOk(scan)
    },
  },
  {
    definition: {
      name: 'board_scan_status',
      description: 'Query the progress and discovered rows of a hardware scan by ID.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Scan ID returned by board_scan' } },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (args, ctx) => {
      const id = asString(args.id, 'id')
      return toolOk(ctx.service.scan(id))
    },
  },
  {
    definition: {
      name: 'board_proposals_resolve',
      description: 'Apply or reject pending hardware scan proposals (from board_list or board_scan).',
      inputSchema: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Proposal IDs to resolve' },
          decision: { type: 'string', enum: ['apply', 'reject'], description: 'Whether to apply or reject the proposals' },
          names: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional map of proposalId -> custom board name for reset-only new boards' },
        },
        required: ['ids', 'decision'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const ids = asStringArray(args.ids, 'ids')
      const decision = asString(args.decision, 'decision')
      if (decision !== 'apply' && decision !== 'reject') {
        throw new BoardError('invalid', 'decision 必须是 apply 或 reject')
      }
      const names: Record<string, string> = {}
      if (args.names && typeof args.names === 'object') {
        for (const [k, v] of Object.entries(args.names as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) names[k] = v.trim()
        }
      }
      await ctx.service.resolveProposals(ctx.session.holder, ids, decision, names)
      return toolOk({ ok: true, decision, count: ids.length })
    },
  },
]
