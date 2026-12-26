/** Versioned manager IPC messages for modules exposing generic external boards. */

import type { Board } from '../../shared/types.ts'

export const EXTERNAL_BOARDS_PROTOCOL = 'boardlab.external-boards/1'
export const EXTERNAL_BOARDS_PROTOCOL_HEADER = 'x-boardlab-external-boards'

export function parseExternalBoards(value: unknown): Board[] | null {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { boards?: unknown }).boards)) return null
  const boards = (value as { boards: unknown[] }).boards
  if (!boards.every(board => board && typeof board === 'object' && typeof (board as { name?: unknown }).name === 'string')) return null
  return boards as Board[]
}
