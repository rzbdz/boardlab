import { stripAnsi, type BoardService } from '../service.ts'
import type { McpSession } from './types.ts'

export const STATIC_RESOURCES = [
  {
    uri: 'boardlab://state',
    name: 'BoardLab Live State',
    description: 'Full live snapshot of boards, slots, leases, proposals, and update status.',
    mimeType: 'application/json',
  },
  {
    uri: 'boardlab://updates',
    name: 'BoardLab Updates Summary',
    description: 'Current BoardLab self-update channel/status and pending module updates.',
    mimeType: 'application/json',
  },
  {
    uri: 'boardlab://firmware',
    name: 'Module Firmware Catalog',
    description: 'Catalog of verified firmware files provided by enabled modules.',
    mimeType: 'application/json',
  },
  {
    uri: 'boardlab://modules',
    name: 'Installed BoardLab Modules',
    description: 'Installed out-of-process modules and their runtime states.',
    mimeType: 'application/json',
  },
]

export const RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'boardlab://boards/{name}',
    name: 'Board Detail',
    description: 'Board metadata, chips, lease status, waiters, and recent actions.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'boardlab://boards/{name}/log',
    name: 'Board Serial Log',
    description: 'Recent 200 lines of ANSI-stripped serial console output for a board.',
    mimeType: 'text/plain',
  },
  {
    uriTemplate: 'boardlab://boards/{name}/{die}/log',
    name: 'Chip Serial Log',
    description: 'Recent 200 lines of ANSI-stripped serial console output for a specific die on a multi-chip board.',
    mimeType: 'text/plain',
  },
]

export const PROMPTS = [
  {
    name: 'board_workflow',
    description: 'Standard safe BoardLab workflow: inspect -> lock -> operate -> collect serial evidence -> unlock.',
    arguments: [
      { name: 'board', description: 'Optional target board name', required: false },
      { name: 'task', description: 'Optional task description', required: false },
    ],
  },
  {
    name: 'kernel_memory_boot',
    description: 'Safe fastboot RAM boot workflow for testing a compiled kernel/U-Boot without flashing persistent storage.',
    arguments: [
      { name: 'board', description: 'Target board name', required: true },
      { name: 'imagePath', description: 'Absolute path to kernel Image.itb on the boardd host', required: false },
    ],
  },
  {
    name: 'serial_debug',
    description: 'Inspect serial console history and run diagnostic commands safely under a board lease.',
    arguments: [
      { name: 'board', description: 'Target board name', required: true },
      { name: 'symptom', description: 'Observed symptom or issue to investigate', required: false },
    ],
  },
]

export async function readResource(
  service: BoardService,
  uri: string,
  session: McpSession,
): Promise<{ contents: Array<{ uri: string, mimeType: string, text: string }> }> {
  if (uri === 'boardlab://state') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(service.state(session.holder), null, 2) }] }
  }
  if (uri === 'boardlab://updates') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(service.updatesSummary(), null, 2) }] }
  }
  if (uri === 'boardlab://firmware') {
    const { firmware } = service.state(session.holder)
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(firmware, null, 2) }] }
  }
  if (uri === 'boardlab://modules') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(service.modules(), null, 2) }] }
  }

  const dieLogMatch = uri.match(/^boardlab:\/\/boards\/([^/]+)\/([^/]+)\/log$/)
  if (dieLogMatch) {
    const board = decodeURIComponent(dieLogMatch[1]!)
    const die = decodeURIComponent(dieLogMatch[2]!)
    const lines = (await service.log(board, die, 200)).map(stripAnsi)
    return { contents: [{ uri, mimeType: 'text/plain', text: lines.join('\n') }] }
  }

  const logMatch = uri.match(/^boardlab:\/\/boards\/([^/]+)\/log$/)
  if (logMatch) {
    const board = decodeURIComponent(logMatch[1]!)
    const lines = (await service.log(board, undefined, 200)).map(stripAnsi)
    return { contents: [{ uri, mimeType: 'text/plain', text: lines.join('\n') }] }
  }

  const boardMatch = uri.match(/^boardlab:\/\/boards\/([^/]+)$/)
  if (boardMatch) {
    const board = decodeURIComponent(boardMatch[1]!)
    const detail = service.detail(board)
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(detail, null, 2) }] }
  }

  throw Object.assign(new Error(`Resource not found: ${uri}`), { rpcCode: -32002 })
}

export function getPrompt(
  name: string,
  args: Record<string, string>,
): { description: string, messages: Array<{ role: 'user', content: { type: 'text', text: string } }> } {
  if (name === 'board_workflow') {
    const board = args.board || '<board>'
    const task = args.task || 'operate the board'
    return {
      description: 'Standard safe BoardLab workflow',
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: [
            `Task: ${task} on ${board}.`,
            'Follow this safe BoardLab procedure:',
            '1. Call board_list to verify board availability and chip names.',
            `2. Call board_lock(board="${board}", purpose="${task}") before any control or serial write.`,
            '3. Perform the required reset/send/boot/flash operations.',
            '4. Collect evidence with board_log and include relevant serial output in your report.',
            `5. Always call board_unlock(board="${board}") when finished (even if an intermediate step fails).`,
          ].join('\n'),
        },
      }],
    }
  }
  if (name === 'kernel_memory_boot') {
    const board = args.board || '<board>'
    const imagePath = args.imagePath || '<absolute-path-to-Image.itb>'
    return {
      description: 'Fastboot RAM boot procedure',
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: [
            `Memory-boot ${imagePath} on ${board} via BoardLab MCP:`,
            `1. Call board_lock(board="${board}", purpose="RAM boot kernel").`,
            `2. Call board_fastboot(board="${board}") and confirm download port via board_fastboot_status(board="${board}").`,
            `3. Call board_boot(board="${board}", files=["fsbl", "u-boot-opensbi", "${imagePath}"]).`,
            `4. Verify kernel boot by reading board_log(board="${board}", lines=300).`,
            `5. Call board_unlock(board="${board}") when done (if it is a shared lab board, reset it back to its default OS first).`,
          ].join('\n'),
        },
      }],
    }
  }
  if (name === 'serial_debug') {
    const board = args.board || '<board>'
    const symptom = args.symptom ? ` Symptom: ${args.symptom}.` : ''
    return {
      description: 'Serial console investigation workflow',
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: [
            `Investigate ${board} via serial console.${symptom}`,
            `1. Start with read-only board_show(board="${board}") and board_log(board="${board}", lines=200).`,
            `2. Only if interactive commands are needed, call board_lock(board="${board}", purpose="serial debug"), run board_send with explicit wait/timeoutMs, then call board_unlock(board="${board}").`,
            '3. Summarize findings with actual serial log excerpts.',
          ].join('\n'),
        },
      }],
    }
  }
  throw Object.assign(new Error(`Prompt not found: ${name}`), { rpcCode: -32602 })
}
