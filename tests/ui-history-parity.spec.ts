import { describe, expect, it } from 'vitest'
import type { Action, HistoryResponse } from '../src/shared/types.ts'
import { emptyHistoryFilters, filterHistory, historyBoards } from '../src/ui/features/history/historyFilters.ts'
import { buildHistoryEntries } from '../src/ui/features/history/historyModel.ts'

const viewer = 'user:alex'
const startedAt = '2026-01-04T12:00:00.000Z'
const empty: HistoryResponse = { actions: [], leases: [], scans: [], hasMore: false }
const action = (fields: Partial<Action>): Action => ({
  id: 1, at: '2026-01-04T12:01:00.000Z', actor: viewer, board: 'Alpha', kind: 'reset',
  detail: null, ok: true, message: null, ...fields,
})

describe('history drill-down', () => {
  it('combines record type, board, viewer, failure and nonadjacent search terms in folded steps', () => {
    const entries = buildHistoryEntries({
      ...empty,
      leases: [
        { id: 'mine', board: 'Alpha', holder: viewer, purpose: 'Bring-up', startedAt, status: 'held', endedAt: null, endReason: null },
        { id: 'other', board: 'Beta', holder: 'user:sam', purpose: 'Bring-up', startedAt, status: 'held', endedAt: null, endReason: null },
      ],
      actions: [
        action({ ok: false, message: 'USB timeout' }),
        action({ id: 2, board: 'Beta', actor: 'user:sam', ok: false, message: 'USB timeout' }),
        action({ id: 3, kind: 'edit', ok: false, message: 'USB timeout during Bring-up' }),
      ],
    }, viewer)

    const leaseActorKey = entries.find(entry => entry.id === 'lease:mine')?.actorKey
    expect(leaseActorKey).toBeTruthy()
    const matches = filterHistory(entries, { query: ' TIMEOUT  Bring-up ', kind: 'lease', actor: leaseActorKey!, board: 'Alpha', failed: true })
    expect(matches.map(entry => entry.id)).toEqual(['lease:mine'])
    expect(matches[0]?.steps).toContainEqual(expect.objectContaining({ action: '复位', error: 'USB timeout', fail: true }))
    expect(filterHistory(entries, { ...emptyHistoryFilters, kind: 'action' }).map(entry => entry.id)).toEqual(['action:3'])
    expect(filterHistory(entries, emptyHistoryFilters)).toEqual(entries)
  })

  it('finds grouped operations and scans under every associated board', () => {
    const entries = buildHistoryEntries({
      ...empty,
      actions: [action({ kind: 'edit' }), action({ id: 2, kind: 'edit', board: 'Beta' })],
      scans: [{
        id: 'scan', holder: viewer, scope: [1, 2], status: 'done', startedAt, finishedAt: startedAt,
        message: null, steps: [], result: [{ slot: 2, board: 'Beta', chips: [], flags: [] }],
      }],
    }, viewer)

    expect([...new Set(entries.flatMap(historyBoards))].sort()).toEqual(['Alpha', 'Beta'])
    expect(filterHistory(entries, { ...emptyHistoryFilters, board: 'Beta' }).map(entry => entry.kind)).toEqual(['action', 'scan'])
    expect(filterHistory(entries, { ...emptyHistoryFilters, board: 'Alpha' }).map(entry => entry.kind)).toEqual(['action'])
  })
})

