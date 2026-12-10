import { BoardError } from '../../service.ts'
import { asOptionalBoolean, asOptionalNumber, asOptionalString, asString, asStringArray, toolOk } from '../args.ts'
import { callerFor } from '../sessions.ts'
import type { McpToolEntry } from '../types.ts'

export const controlTools: McpToolEntry[] = [
  {
    definition: {
      name: 'board_reset',
      description: 'Power-cycle / hardware reset a board (requires holding its lease).',
      inputSchema: {
        type: 'object',
        properties: { board: { type: 'string', description: 'Board name' } },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      await ctx.service.reset(board, callerFor(ctx.session, board))
      return toolOk({ ok: true, board, mode: 'normal' })
    },
  },
  {
    definition: {
      name: 'board_fastboot',
      description: 'Trigger hardware fastboot / download mode on a board (requires holding its lease).',
      inputSchema: {
        type: 'object',
        properties: { board: { type: 'string', description: 'Board name' } },
        required: ['board'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      await ctx.service.fastboot(board, callerFor(ctx.session, board))
      return toolOk({ ok: true, board, mode: 'fastboot' })
    },
  },
  {
    definition: {
      name: 'board_send',
      description: 'Send text or a command to the serial console of a locked board, optionally waiting for a regex pattern in the response.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          text: { type: 'string', description: 'Text or command to send' },
          die: { type: 'string', description: 'Optional chip die name' },
          newline: { type: 'boolean', description: 'Append newline after text (default true; set false for raw keys like U-Boot autoboot interrupt)' },
          wait: { type: 'string', description: 'Optional regex pattern to wait for in serial output (e.g. "=> " or "login:")' },
          timeoutMs: { type: 'number', description: 'Wait timeout in milliseconds (e.g. 10000)', minimum: 0, maximum: 300000 },
        },
        required: ['board', 'text'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      if (typeof args.text !== 'string') throw new BoardError('invalid', '参数 text 必须是字符串')
      const result = await ctx.service.send(board, callerFor(ctx.session, board), {
        die: asOptionalString(args.die),
        text: args.text,
        newline: asOptionalBoolean(args.newline) ?? true,
        wait: asOptionalString(args.wait),
        timeoutMs: asOptionalNumber(args.timeoutMs),
      })
      return toolOk(result)
    },
  },
  {
    definition: {
      name: 'board_stage',
      description: 'Load a module-provided verified firmware image into RAM via fastboot without flashing persistent storage (requires lease).',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          firmware: { type: 'string', description: 'Module firmware purpose name from board_firmware_list (e.g. "minor-board-info")' },
          die: { type: 'string', description: 'Optional chip die name' },
        },
        required: ['board', 'firmware'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const firmware = asString(args.firmware, 'firmware')
      const output = await ctx.service.stage(board, callerFor(ctx.session, board), {
        die: asOptionalString(args.die),
        firmware,
      })
      return toolOk({ ok: true, board, firmware, output })
    },
  },
  {
    definition: {
      name: 'board_boot',
      description: 'Memory-boot a sequence of firmware and kernel images via fastboot (requires lease). Bare names like "fsbl" or "u-boot-opensbi" resolve to firmware provided by enabled modules; file paths must be absolute paths on the boardd host.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          files: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: 'Ordered list of module firmware names and/or absolute file paths (e.g. ["fsbl", "u-boot-opensbi", "/path/to/Image.itb"])',
          },
          die: { type: 'string', description: 'Optional chip die name' },
        },
        required: ['board', 'files'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const files = asStringArray(args.files, 'files')
      const output = await ctx.service.boot(board, callerFor(ctx.session, board), {
        die: asOptionalString(args.die),
        files,
      })
      return toolOk({ ok: true, board, files, output })
    },
  },
  {
    definition: {
      name: 'board_flash',
      description: 'Flash a partition on a board via fastboot (requires lease; modifies persistent storage). Works identically on local and remote-peer boards.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          partition: { type: 'string', description: 'Target fastboot partition name (e.g. "boot", "rootfs", "uboot")' },
          file: { type: 'string', description: 'Module firmware name or absolute path to image file on the boardd host' },
          die: { type: 'string', description: 'Optional chip die name' },
          reboot: { type: 'boolean', description: 'Reboot board immediately after flashing (default false)' },
        },
        required: ['board', 'partition', 'file'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const partition = asString(args.partition, 'partition')
      const file = asString(args.file, 'file')
      const output = await ctx.service.flash(board, callerFor(ctx.session, board), {
        die: asOptionalString(args.die),
        partition,
        file,
        reboot: asOptionalBoolean(args.reboot) ?? false,
      })
      return toolOk({ ok: true, board, partition, file, output })
    },
  },
  {
    definition: {
      name: 'board_fastboot_command',
      description: 'Execute an allow-listed fastboot command (getvar, erase, reboot) on a locked board.',
      inputSchema: {
        type: 'object',
        properties: {
          board: { type: 'string', description: 'Board name' },
          action: { type: 'string', enum: ['getvar', 'erase', 'reboot'], description: 'Fastboot command to run' },
          arg: { type: 'string', description: 'Argument for getvar/erase or optional target for reboot (e.g. "bootloader")' },
          die: { type: 'string', description: 'Optional chip die name' },
        },
        required: ['board', 'action'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    readOnly: false,
    run: async (args, ctx) => {
      const board = asString(args.board, 'board')
      const action = asString(args.action, 'action')
      if (action !== 'getvar' && action !== 'erase' && action !== 'reboot') {
        throw new BoardError('invalid', `不支持的 fastboot action：${action}`)
      }
      const output = await ctx.service.fastbootCommand(board, callerFor(ctx.session, board), {
        die: asOptionalString(args.die),
        action,
        arg: asOptionalString(args.arg),
      })
      return toolOk({ ok: true, board, action, output })
    },
  },
]
