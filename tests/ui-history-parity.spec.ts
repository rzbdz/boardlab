import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Action, HistoryResponse } from '../src/shared/types.ts'
import { emptyHistoryFilters, filterHistory, historyBoards } from '../src/ui/features/history/historyFilters.ts'
import { buildHistoryEntries } from '../src/ui/features/history/historyModel.ts'
import { nextHistoryLimit, requestHistory, type HistorySnapshot } from '../src/ui/features/history/historyRequest.ts'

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

describe('history loading and recovery', () => {
  afterEach(() => vi.unstubAllGlobals())

  function historyClient() {
    vi.stubGlobal('localStorage', { getItem: () => null })
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    let snapshot: HistorySnapshot = { data: null, loadedLimit: 0, status: 'loading' }
    return {
      fetch,
      get snapshot() { return snapshot },
      load: (limit: number, signal = new AbortController().signal) => requestHistory(limit, signal, update => { snapshot = update(snapshot) }),
    }
  }

  it('recovers from an initial HTTP failure without treating it as an empty history', async () => {
    const client = historyClient()
    client.fetch.mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }))
    await client.load(50)
    expect(client.snapshot).toEqual({ data: null, loadedLimit: 0, status: 'error' })

    client.fetch.mockResolvedValueOnce(Response.json(empty))
    const retry = client.load(50)
    expect(client.snapshot.status).toBe('loading')
    await retry
    expect(client.snapshot).toEqual({ data: empty, loadedLimit: 50, status: 'ready' })
    expect(nextHistoryLimit(client.snapshot)).toBeNull()
  })

  it('retains results after a failed older-page request and retries the same range', async () => {
    const client = historyClient()
    const recent = { ...empty, actions: [action({})], hasMore: true }
    client.fetch.mockResolvedValueOnce(Response.json(recent)).mockRejectedValueOnce(new TypeError('offline'))
    await client.load(50)
    await client.load(nextHistoryLimit(client.snapshot)!)
    expect(client.snapshot).toEqual({ data: recent, loadedLimit: 50, status: 'error' })

    const full = { ...empty, actions: [...recent.actions, action({ id: 2, at: startedAt })] }
    client.fetch.mockResolvedValueOnce(Response.json(full))
    await client.load(nextHistoryLimit(client.snapshot)!)
    expect(client.snapshot).toEqual({ data: full, loadedLimit: 100, status: 'ready' })
    expect(client.fetch.mock.calls.map(([path]) => path)).toEqual([
      '/api/history?limit=50', '/api/history?limit=100', '/api/history?limit=100',
    ])
    expect(nextHistoryLimit(client.snapshot)).toBeNull()
  })

  it.each(['success', 'failure'])('ignores stale %s after a newer request has settled', async outcome => {
    const client = historyClient()
    let settle!: () => void
    const stale = new Promise<Response>((resolve, reject) => {
      settle = () => {
        if (outcome === 'success') resolve(Response.json({ ...empty, hasMore: true }))
        else reject(new TypeError('offline'))
      }
    })
    client.fetch.mockReturnValueOnce(stale).mockResolvedValueOnce(Response.json(empty))
    const controller = new AbortController()
    const first = client.load(50, controller.signal)
    controller.abort()
    await client.load(100)
    settle()
    await first
    expect(client.snapshot).toEqual({ data: empty, loadedLimit: 100, status: 'ready' })
  })

  it('stops requesting older pages at the API limit even when the response reports more', () => {
    const snapshot: HistorySnapshot = { data: { ...empty, hasMore: true }, loadedLimit: 950, status: 'ready' }
    expect(nextHistoryLimit(snapshot)).toBe(1000)
    expect(nextHistoryLimit({ ...snapshot, loadedLimit: 1000 })).toBeNull()
  })
})
