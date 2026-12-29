import { stripAnsi } from '../../service.ts'
import { asOptionalNumber, asOptionalString, asString, formatUpdateNotice, toolOk } from '../args.ts'
import type { McpToolEntry } from '../types.ts'

export const boardTools: McpToolEntry[] = [
  {
    definition: {
      name: 'board_list',
      description: 'List all boards (local and peer-shared), hardware slots, pending scan proposals, any BoardLab/module update notice, and you: the holder this session acts as (agent:<owner>:<client>/<session>).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (_args, ctx) => {
      const state = ctx.service.state(ctx.session.holder)
      const updateNotice = formatUpdateNotice(state.updates)
      return toolOk({
        you: ctx.session.holder,
        boards: state.boards,
        slots: state.slots,
        proposals: state.proposals,
        ...(updateNotice ? { updateNotice } : {}),
      })
    },
  },
  {
    definition: {
      name: 'board_show',
      description: 'Get full details for a single board including chips, active lease, waiting queue, notes, and recent audit actions.',
      inputSchema: {
        type: 'object',
        properties: { board: { type: 'string', description: 'Board name from board_list' } },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (args, ctx) => {
      const board = asString(args.board, 'board')
      return toolOk(ctx.service.detail(board))
    },
  },
  {
    definition: {
      name: 'board_log',
      description: 'Read recent ANSI-stripped serial console log lines for a board (read-only, no lock required).',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          die: { type: 'string', description: 'Optional chip die name on multi-chip boards (e.g. "die0", "die1")' },
          lines: { type: 'number', description: 'Number of trailing lines to return (default 200)', minimum: 1, maximum: 5000 },
        },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const die = asOptionalString(args.die)
      const lines = asOptionalNumber(args.lines) ?? 200
      const raw = await ctx.service.log(board, die, lines)
      const cleaned = raw.map(stripAnsi)
      return toolOk({ board, die: die ?? null, count: cleaned.length, lines: cleaned }, cleaned.join('\n') || '(no output)')
    },
  },
  {
    definition: {
      name: 'board_fastboot_status',
      description: 'Check whether the board fastboot download port is currently detected (works for both local and remote-peer boards).',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          die: { type: 'string', description: 'Optional chip die name' },
        },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const die = asOptionalString(args.die)
      return toolOk(await ctx.service.fastbootStatus(board, die))
    },
  },
  {
    definition: {
      name: 'board_firmware_list',
      description: 'List verified firmware files provided by enabled modules (such as fsbl, u-boot-opensbi, minor-board-info) with sha256.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (_args, ctx) => {
      const { firmware } = ctx.service.state(ctx.session.holder)
      return toolOk({ firmware })
    },
  },
  {
    definition: {
      name: 'board_history',
      description: 'Read recent audit history of actions, leases, and scans across all boards.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max number of recent actions (default 50)', minimum: 1, maximum: 500 },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (args, ctx) => {
      const limit = asOptionalNumber(args.limit) ?? 50
      return toolOk(ctx.service.history(limit))
    },
  },
  {
    definition: {
      name: 'board_runs',
      description: 'List recent kernel provider execution runs and their statuses.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max number of runs (default 50)', minimum: 1, maximum: 200 },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    readOnly: true,
    run: (args, ctx) => {
      const limit = asOptionalNumber(args.limit) ?? 50
      return toolOk({ runs: ctx.service.runs(limit) })
    },
  },
]
