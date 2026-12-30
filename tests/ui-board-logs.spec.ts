import { describe, expect, it } from 'vitest'
import {
  createLogRequests,
  offersBoardLogs,
  pickLogDie,
  readableLogChips,
  staleLogNotice,
  type LogView,
} from '../src/ui/features/boards/boardLog.ts'
import { filterLogLines } from '../src/ui/features/boards/logLines.ts'
import { chip, testBoard } from './helpers/ui-boards.ts'

const lines = ['U-Boot 2025.10', 'Starting Linux kernel', 'linux: booted', 'login:']

describe('board log filtering', () => {
  it('returns every line, numbered from 1, for an empty query', () => {
    expect(filterLogLines(lines, '')).toEqual(lines.map((line, index) => ({ line, number: index + 1 })))
    expect(filterLogLines(lines, '   ')).toHaveLength(lines.length)
  })

  it('matches ignoring case and surrounding spaces, keeping original numbers', () => {
    expect(filterLogLines(lines, '  LINUX ')).toEqual([
      { line: 'Starting Linux kernel', number: 2 },
      { line: 'linux: booted', number: 3 },
    ])
  })

  it('returns an empty list when nothing matches', () => {
    expect(filterLogLines(lines, 'panic')).toEqual([])
    expect(filterLogLines([], 'linux')).toEqual([])
  })
})

const NO_READ = { consoleRead: false, control: true, ramBoot: true, flash: true, steal: false }
const dies = (board: Parameters<typeof readableLogChips>[0]) => readableLogChips(board).map(item => item.die)

describe('board log availability', () => {
  it('reads only ports with a bound device', () => {
    expect(dies(testBoard({ chips: [chip('die0'), chip('die1', false)] }))).toEqual(['die0'])
    expect(offersBoardLogs(testBoard({ chips: [chip('die0', false), chip('die1', false)] }))).toBe(false)
  })

  it('is not offered for a board without ports', () => {
    expect(offersBoardLogs(testBoard({ chips: [] }))).toBe(false)
  })

  it('needs console permission and a connected peer on a remote board', () => {
    expect(dies(testBoard({ remote: {}, chips: [chip('die0'), chip('die1')] }))).toEqual(['die0', 'die1'])
    expect(offersBoardLogs(testBoard({ remote: { permissions: NO_READ } }))).toBe(false)
    expect(offersBoardLogs(testBoard({ remote: { connected: false } }))).toBe(false)
  })

  it('keeps the chosen port while it can be read and falls back to the first one', () => {
    const chips = [chip('die0'), chip('die1')]
    expect(pickLogDie(chips, 'die1')).toBe('die1')
    expect(pickLogDie(chips, 'gone')).toBe('die0')
    expect(pickLogDie(chips, undefined)).toBe('die0')
    expect(pickLogDie([], 'die0')).toBeUndefined()
  })
})

function deferred() {
  let resolve!: (value: { lines: string[] }) => void
  let reject!: (error: Error) => void
  const promise = new Promise<{ lines: string[] }>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function harness() {
  const pending: Array<{ die: string } & ReturnType<typeof deferred>> = []
  const views: LogView[] = []
  const requests = createLogRequests(die => {
    const request = { die, ...deferred() }
    pending.push(request)
    return request.promise
  }, view => views.push(view))
  return { pending, views, requests }
}

describe('board log requests', () => {
  it('loads a port and keeps its lines while it refreshes', async () => {
    const { pending, requests } = harness()
    const first = requests.load('die0')
    expect(requests.view).toEqual({ die: 'die0', lines: null, error: null, loading: true })
    pending[0]!.resolve({ lines: ['a'] })
    await first
    expect(requests.view).toEqual({ die: 'die0', lines: ['a'], error: null, loading: false })

    const second = requests.load('die0')
    expect(requests.view).toEqual({ die: 'die0', lines: ['a'], error: null, loading: true })
    pending[1]!.resolve({ lines: ['a', 'b'] })
    await second
    expect(requests.view).toEqual({ die: 'die0', lines: ['a', 'b'], error: null, loading: false })
  })

  it('keeps the old lines with the error when a refresh fails, and clears the error on success', async () => {
    const { pending, requests } = harness()
    const first = requests.load('die0')
    pending[0]!.resolve({ lines: ['old'] })
    await first
    const failed = requests.load('die0')
    pending[1]!.reject(new Error('串口离线'))
    await failed
    expect(requests.view).toEqual({ die: 'die0', lines: ['old'], error: '串口离线', loading: false })
    const retry = requests.load('die0')
    expect(requests.view).toMatchObject({ lines: ['old'], loading: true })
    pending[2]!.resolve({ lines: ['new'] })
    await retry
    expect(requests.view).toEqual({ die: 'die0', lines: ['new'], error: null, loading: false })
  })

  it('does not show the lines of another port while switching', async () => {
    const { pending, requests } = harness()
    const first = requests.load('die0')
    pending[0]!.resolve({ lines: ['die0 line'] })
    await first
    void requests.load('die1')
    expect(requests.view).toEqual({ die: 'die1', lines: null, error: null, loading: true })
  })

  it('drops a late answer for the port that was switched away from', async () => {
    const { pending, requests } = harness()
    const slow = requests.load('die0')
    const fast = requests.load('die1')
    pending[1]!.resolve({ lines: ['die1 line'] })
    await fast
    pending[0]!.resolve({ lines: ['die0 line'] })
    await slow
    expect(requests.view).toEqual({ die: 'die1', lines: ['die1 line'], error: null, loading: false })
  })

  it('drops a late answer or failure of an older refresh', async () => {
    const { pending, requests } = harness()
    const older = requests.load('die0')
    const newer = requests.load('die0')
    pending[1]!.resolve({ lines: ['newer'] })
    await newer
    pending[0]!.reject(new Error('超时'))
    await older
    expect(requests.view).toEqual({ die: 'die0', lines: ['newer'], error: null, loading: false })
  })

  it('drops every answer after cancel', async () => {
    const { pending, views, requests } = harness()
    const request = requests.load('die0')
    requests.cancel()
    const count = views.length
    pending[0]!.resolve({ lines: ['late'] })
    await request
    expect(views).toHaveLength(count)
  })

  it('says that the lines shown after a failed refresh are old', () => {
    expect(staleLogNotice('串口离线')).toBe('刷新失败：串口离线。下面是之前读到的日志。')
    expect(staleLogNotice('读取超时。')).toBe('刷新失败：读取超时。下面是之前读到的日志。')
  })
})
