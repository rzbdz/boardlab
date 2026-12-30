import { afterEach, describe, expect, it } from 'vitest'
import { button, buttons, cleanup, click, fakeDocument, h, render, stubFetch, textOf, waitFor } from './helpers/ui-dom.ts'
import type { HistoryResponse, Scan } from '../src/shared/types.ts'
import { HistoryPage } from '../src/ui/features/history/HistoryPage.tsx'
import {
  HistoryLoader,
  historyLoadErrorMessage,
  type HistoryLoadState,
} from '../src/ui/features/history/historyRecovery.ts'
import { YOU } from './helpers/ui-boards.ts'
import { inShell } from './helpers/ui-shell.ts'

afterEach(cleanup)

interface Pending {
  limit: number
  resolve: (data: HistoryResponse) => void
  reject: (error: Error) => void
}

function response(tag: string, hasMore = true): HistoryResponse {
  return { actions: [], leases: [], scans: [{ id: tag } as never], hasMore }
}

function tagOf(state: HistoryLoadState): string | undefined {
  return (state.data?.scans[0] as { id?: string } | undefined)?.id
}

function setup() {
  const pending: Pending[] = []
  const states: HistoryLoadState[] = []
  const loader = new HistoryLoader(
    limit => new Promise<HistoryResponse>((resolve, reject) => { pending.push({ limit, resolve, reject }) }),
    state => { states.push(state) },
  )
  const settle = () => new Promise<void>(resolve => setImmediate(resolve))
  return { loader, pending, states, settle }
}

describe('history load errors', () => {
  it('keeps the server message and has a fallback', () => {
    expect(historyLoadErrorMessage(new Error('连接中断'))).toBe('连接中断')
    expect(historyLoadErrorMessage({})).toBe('无法加载历史记录。')
  })
})

describe('history loader', () => {
  it('ignores an older answer that arrives after a newer one', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.reload()
    loader.loadMore()
    expect(pending.map(p => p.limit)).toEqual([50, 50, 100])
    pending[2]!.resolve(response('more', false))
    await settle()
    pending[1]!.resolve(response('stale'))
    await settle()
    expect(tagOf(loader.current)).toBe('more')
    expect(loader.current.limit).toBe(100)
    expect(loader.current.data?.hasMore).toBe(false)
    expect(loader.current.loadingMore).toBe(false)
  })

  it('ignores an older failure after a newer success', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    loader.reload()
    pending[1]!.resolve(response('new'))
    await settle()
    pending[0]!.reject(new Error('旧请求失败'))
    await settle()
    expect(loader.current.error).toBeNull()
    expect(tagOf(loader.current)).toBe('new')
  })

  it('does not let an older request end a running load-more', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    loader.loadMore()
    pending[0]!.resolve(response('old'))
    await settle()
    expect(loader.current.loadingMore).toBe(true)
    expect(loader.current.limit).toBe(50)
    expect(tagOf(loader.current)).toBe('old')
    pending[1]!.resolve(response('more'))
    await settle()
    expect(loader.current.loadingMore).toBe(false)
    expect(loader.current.limit).toBe(100)
  })

  it('keeps the error through reloads until one succeeds', async () => {
    const { loader, pending, states, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.reload()
    pending[1]!.reject(new Error('连接中断'))
    await settle()
    const from = states.length
    loader.reload()
    loader.retry()
    expect(loader.current.retrying).toBe(true)
    pending[2]!.reject(new Error('旧的失败'))
    await settle()
    expect(loader.current).toMatchObject({ error: '旧的失败', retrying: true })
    pending[3]!.reject(new Error('仍然连接中断'))
    await settle()
    expect(states.slice(from).every(state => state.error !== null)).toBe(true)
    expect(loader.current.error).toBe('仍然连接中断')
    expect(loader.current.retrying).toBe(false)
    expect(tagOf(loader.current)).toBe('first')
    loader.reload()
    pending[4]!.resolve(response('back'))
    await settle()
    expect(loader.current.error).toBeNull()
    expect(tagOf(loader.current)).toBe('back')
  })

  it('keeps the error without data while a retry runs', async () => {
    const { loader, pending, states, settle } = setup()
    loader.reload()
    pending[0]!.reject(new Error('连接中断'))
    await settle()
    const from = states.length
    loader.retry()
    loader.reload()
    expect(loader.current).toMatchObject({ error: '连接中断', retrying: true, data: null })
    pending[2]!.resolve(response('ok'))
    await settle()
    expect(states.slice(from, -1).every(state => state.error === '连接中断')).toBe(true)
    expect(loader.current).toMatchObject({ error: null, retrying: false })
  })

  it('raises the limit only after the larger answer arrived and repeats a failed load-more', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.loadMore()
    expect(loader.current.limit).toBe(50)
    pending[1]!.reject(new Error('超时'))
    await settle()
    expect(loader.current).toMatchObject({ limit: 50, loadingMore: false, error: '超时' })
    loader.loadMore()
    expect(pending[2]!.limit).toBe(100)
    pending[2]!.resolve(response('more'))
    await settle()
    expect(loader.current).toMatchObject({ limit: 100, error: null })
    loader.reload()
    expect(pending[3]!.limit).toBe(100)
  })

  it('carries a running load-more through an automatic reload', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.loadMore()
    loader.loadMore()
    loader.reload()
    expect(pending.map(p => p.limit)).toEqual([50, 100, 100])
    pending[1]!.resolve(response('more-old'))
    await settle()
    expect(loader.current).toMatchObject({ limit: 100, loadingMore: false })
    expect(tagOf(loader.current)).toBe('more-old')
    pending[2]!.resolve(response('more-new'))
    await settle()
    expect(loader.current).toMatchObject({ limit: 100, loadingMore: false })
    expect(tagOf(loader.current)).toBe('more-new')
    loader.reload()
    expect(pending[3]!.limit).toBe(100)
  })

  it('never replaces the data of a larger limit by an older, smaller answer', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.reload()
    loader.loadMore()
    pending[2]!.resolve(response('more'))
    await settle()
    pending[1]!.resolve(response('small'))
    await settle()
    expect(loader.current).toMatchObject({ limit: 100, loadingMore: false })
    expect(tagOf(loader.current)).toBe('more')
  })

  it('ends a failed load-more only when no newer request for that limit is running', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.resolve(response('first'))
    await settle()
    loader.loadMore()
    loader.reload()
    expect(pending.map(p => p.limit)).toEqual([50, 100, 100])
    pending[1]!.reject(new Error('超时'))
    await settle()
    expect(loader.current).toMatchObject({ error: '超时', loadingMore: true, limit: 50 })
    pending[2]!.reject(new Error('仍然超时'))
    await settle()
    expect(loader.current).toMatchObject({ error: '仍然超时', loadingMore: false, limit: 50 })
    loader.loadMore()
    expect(pending[3]!.limit).toBe(100)
  })

  it('keeps the retry running until an answer at least as new as the retry arrives', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    pending[0]!.reject(new Error('连接中断'))
    await settle()
    loader.reload()
    loader.retry()
    pending[1]!.reject(new Error('还在中断'))
    await settle()
    expect(loader.current).toMatchObject({ retrying: true, error: '还在中断' })
    pending[2]!.reject(new Error('依然中断'))
    await settle()
    expect(loader.current).toMatchObject({ retrying: false, error: '依然中断' })
  })

  it('shows each answer while reloads keep overlapping', async () => {
    const { loader, pending, settle } = setup()
    loader.reload()
    for (let i = 1; i < 10; i++) {
      loader.reload()
      pending[i - 1]!.resolve(response(`r${i - 1}`))
      await settle()
      expect(tagOf(loader.current)).toBe(`r${i - 1}`)
    }
    pending[9]!.resolve(response('r9'))
    await settle()
    expect(tagOf(loader.current)).toBe('r9')
  })

  it('changes nothing after dispose', async () => {
    const { loader, pending, states, settle } = setup()
    loader.reload()
    loader.loadMore()
    const before = states.length
    loader.dispose()
    pending[0]!.resolve(response('late'))
    pending[1]!.reject(new Error('late'))
    loader.retry()
    loader.reload()
    await settle()
    expect(states.length).toBe(before)
  })
})

function scan(slot: number): Scan {
  const at = `2026-01-01T0${slot}:00:00Z`
  return { id: `scan-${slot}`, holder: YOU, scope: [slot], status: 'done', startedAt: at, finishedAt: at, message: null, steps: [], result: [] }
}

/** boardd's /api/history: the scans of the first `limit / 50` pages, or a 503 while `down` is set. */
function historyServer(pages: number) {
  const server = {
    down: false,
    calls: stubFetch(url => {
      if (server.down) return new Response(JSON.stringify({ error: '服务暂停' }), { status: 503 })
      const limit = Number(new URL(url, 'http://boardd').searchParams.get('limit'))
      const shown = Math.min(limit / 50, pages)
      return { actions: [], leases: [], scans: Array.from({ length: shown }, (_, index) => scan(index + 1)), hasMore: shown < pages } satisfies HistoryResponse
    }),
  }
  return server
}

const pageText = () => textOf(fakeDocument.body)

describe('history page', () => {
  it('shows the error with 重试 when the first load fails, and the history once 重试 succeeds', async () => {
    const server = historyServer(1)
    server.down = true
    await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(pageText()).toContain('无法加载历史记录服务暂停'))
    expect(pageText()).not.toContain('正在加载历史记录')

    server.down = false
    await click(button('重试'))
    await waitFor(() => expect(pageText()).toContain('扫描了槽位 1'))
    expect(pageText()).not.toContain('服务暂停')
  })

  it('loads one more page with 加载更多 and hides it when nothing is left', async () => {
    const server = historyServer(2)
    await render(inShell(h(HistoryPage)))
    await waitFor(() => expect(pageText()).toContain('扫描了槽位 1'))
    expect(pageText()).not.toContain('扫描了槽位 2')

    await click(button('加载更多'))
    await waitFor(() => expect(pageText()).toContain('扫描了槽位 2'))
    expect(buttons('加载更多')).toEqual([])
    expect(server.calls.map(call => call.url)).toEqual(['/api/history?limit=50', '/api/history?limit=100'])
  })

  it('keeps the loaded history under a banner with 重试 when a refresh fails', async () => {
    const server = historyServer(1)
    const { rerender } = await render(inShell(h(HistoryPage), { refreshKey: 0 }))
    await waitFor(() => expect(pageText()).toContain('扫描了槽位 1'))

    server.down = true
    await rerender(inShell(h(HistoryPage), { refreshKey: 1 }))
    await waitFor(() => expect(pageText()).toContain('无法刷新历史记录，当前仍显示上次加载的记录。'))
    expect(pageText()).toContain('扫描了槽位 1')

    server.down = false
    await click(button('重试'))
    await waitFor(() => expect(pageText()).not.toContain('无法刷新历史记录'))
    expect(pageText()).toContain('扫描了槽位 1')
  })
})
