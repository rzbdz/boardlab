import { describe, expect, it } from 'vitest'
import {
  boardAction,
  boardLockActions,
  boardLogStatus,
  boardPromptCopy,
  boardQueueEntries,
  boardsSummary,
  boardsTabOptions,
  emptySlotHint,
  EMPTY_LOG_VIEW,
  getBoardRowMeta,
  matchesBoardFilter,
  resolveBoardsView,
  type BoardActionContext,
} from '../src/ui/frontend/sdk.ts'
import { testBoard, YOU } from './helpers/ui-boards.ts'
import { at, BOARDS, SLOTS, slot } from './helpers/ui-boards-page.ts'

describe('the boards page model', () => {
  it('offers 远端插槽 and 空槽位 only with something in them and falls back to an offered tab', () => {
    expect(boardsTabOptions(0, 0, 0).map(tab => tab.key)).toEqual(['local'])
    const all = boardsTabOptions(2, 1, 3)
    expect(all).toEqual([{ key: 'local', label: '本地槽位', count: 2 }, { key: 'remote', label: '远端插槽', count: 1 }, { key: 'empty', label: '空槽位', count: 3 }])
    expect(resolveBoardsView('', all, 2, 1)).toBe('local')
    expect(resolveBoardsView('empty', all, 2, 1)).toBe('empty')
    expect(resolveBoardsView('empty', boardsTabOptions(0, 1, 0), 0, 1)).toBe('remote')
    expect(resolveBoardsView('nonsense', all, 2, 1)).toBe('local')
  })

  it('says how many boards are free and yours, and how to fill an empty slot', () => {
    expect(boardsSummary(BOARDS, YOU)).toBe('3 块空闲，你正在用 1 块')
    expect(boardsSummary([BOARDS[0]!], YOU)).toBe('1 块空闲')
    expect(emptySlotHint(slot(5))).toBe('接上板子后扫描即可登记')
    expect(emptySlotHint({ ...slot(5), canFastboot: false })).toBe('只能复位；接上板子后扫描即可登记')
    expect(emptySlotHint({ ...slot(5), label: '电源 5', canFastboot: false })).toBe('电源 5，只能复位；接上板子后扫描即可登记')
  })

  it('filters boards by their tone', () => {
    const tones = BOARDS.slice(0, 4).map(board => getBoardRowMeta(board, SLOTS, YOU))
    const pick = (filter: Parameters<typeof matchesBoardFilter>[1]) => BOARDS.slice(0, 4).filter((_, index) => matchesBoardFilter(tones[index]!, filter)).map(board => board.name)
    expect(pick('all')).toEqual(['a', 'b', 'c', 'd'])
    expect(pick('free')).toEqual(['a'])
    expect(pick('mine')).toEqual(['b'])
    expect(pick('attention')).toEqual(['d'])
  })
})

function context(board = BOARDS[0]!, busy = false) {
  const calls: string[] = []
  const value: BoardActionContext = {
    board, meta: getBoardRowMeta(board, SLOTS, YOU), you: YOU, busy, consoleAction: { label: '终端', disabledReason: null },
    run: async label => { calls.push(`run:${String(label)}`); return true },
    onPrompt: prompt => { calls.push(`prompt:${prompt.kind}`) },
    onOpen: tab => { calls.push(`open:${tab}`) },
  }
  return { value, calls }
}

describe('board actions', () => {
  it('says what each action is and does', () => {
    const free = context()
    boardAction('lock', free.value).run()
    boardAction('console', free.value).run()
    expect(boardAction('console', free.value)).toMatchObject({ kind: 'console', label: '终端', disabled: false })
    expect(free.calls).toEqual(['prompt:lock', 'open:console'])
    const yours = context(BOARDS[1]!)
    const unlock = boardAction('unlock', yours.value)
    expect(unlock).toMatchObject({ label: '放锁给 alice', disabled: false })
    unlock.run()
    expect(yours.calls).toEqual(['run:已放锁，已交给 alice'])
    expect(boardAction('lock', context(BOARDS[0]!, true).value).disabled).toBe(true)
    expect(boardAction('console', { ...free.value, consoleAction: { label: '控制台', disabledReason: '没有在线的串口' } })).toMatchObject({ disabled: true, title: '没有在线的串口' })
  })

  it('offers 放锁 on your board, 拿锁 on a free one, 排队 on one you do not wait for, nothing on one you wait for', () => {
    expect(BOARDS.slice(0, 3).map(board => boardLockActions(context(board).value).map(action => action.kind))).toEqual([['lock'], ['unlock'], []])
    const other = at(testBoard({ name: 'e', holder: 'user:alice' }), 1)
    expect(boardLockActions(context(other).value).map(action => action.label)).toEqual(['排队'])
  })

  it('lists the queue with positions and says what the prompts ask', () => {
    expect(boardQueueEntries(BOARDS[2]!, YOU).map(entry => [entry.position, entry.who.isYou, entry.purpose])).toEqual([[1, true, '等待使用']])
    expect(boardPromptCopy({ kind: 'queue', board: BOARDS[2]! }, YOU).description).toBe('现在由 alice 在用，前面还有 1 人。轮到你时会自动把锁交给你。')
    expect(boardPromptCopy({ kind: 'steal', board: BOARDS[2]! }, YOU)).toMatchObject({ label: '原因', confirmText: '抢锁', danger: true })
  })
})

describe('the log status', () => {
  it('names what to show in place of the lines', () => {
    expect(boardLogStatus(undefined, EMPTY_LOG_VIEW, 0)).toEqual({ kind: 'no-port' })
    expect(boardLogStatus('die0', { ...EMPTY_LOG_VIEW, die: 'die0', loading: true }, 0)).toEqual({ kind: 'loading' })
    expect(boardLogStatus('die0', { ...EMPTY_LOG_VIEW, die: 'die0', error: '忙' }, 0)).toEqual({ kind: 'error', error: '忙' })
    expect(boardLogStatus('die0', { ...EMPTY_LOG_VIEW, die: 'die0', lines: [] }, 0)).toEqual({ kind: 'empty' })
    expect(boardLogStatus('die0', { ...EMPTY_LOG_VIEW, die: 'die0', lines: ['x'] }, 0)).toEqual({ kind: 'no-match' })
    expect(boardLogStatus('die0', { ...EMPTY_LOG_VIEW, die: 'die0', lines: ['x'], error: '忙' }, 1)).toBeNull()
  })
})
