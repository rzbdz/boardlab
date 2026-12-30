import { describe, expect, it } from 'vitest'
import type { Board, BoardRemote } from '../src/shared/types.ts'
import { groupBoards, LOCAL_GROUP_KEY, LOCAL_GROUP_LABEL } from '../src/ui/features/boards/boardState.ts'

function board(name: string, remote: Partial<BoardRemote> | null = null): Board {
  return {
    name,
    slot: remote ? null : 1,
    serial: null,
    product: null,
    baseMac: null,
    soc: null,
    notes: null,
    source: remote ? 'remote' : 'scan',
    mode: 'normal',
    chips: [],
    lease: null,
    waiters: [],
    lastSeenAt: null,
    remote: remote && {
      moduleId: 'remote-peer',
      peerId: 'pr_00000000',
      peerLabel: 'lab',
      remoteBoard: name,
      remoteSlot: null,
      connected: true,
      canReset: true,
      canFastboot: true,
      permissions: { consoleRead: true, control: true, ramBoot: true, flash: true, steal: false },
      ...remote,
    },
  }
}

const names = (boards: Board[]) => boards.map(b => b.name)

describe('board groups', () => {
  it('returns no groups for no boards', () => {
    expect(groupBoards([])).toEqual([])
  })

  it('puts local boards in one group in their order', () => {
    const groups = groupBoards([board('c'), board('a'), board('b')])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ key: LOCAL_GROUP_KEY, label: LOCAL_GROUP_LABEL, hint: null })
    expect(names(groups[0]!.boards)).toEqual(['c', 'a', 'b'])
  })

  it('keeps two peers with the same label apart and shows their ids', () => {
    const groups = groupBoards([
      board('b1', { peerId: 'pr_bbbb', peerLabel: 'lab-b' }),
      board('x1', { peerId: 'pr_xxxx', peerLabel: 'lab-b' }),
      board('b2', { peerId: 'pr_bbbb', peerLabel: 'lab-b' }),
      board('c1', { peerId: 'pr_cccc', peerLabel: 'lab-c' }),
    ])
    expect(groups.map(g => [g.label, g.hint, names(g.boards)])).toEqual([
      ['lab-b', 'pr_bbbb', ['b1', 'b2']],
      ['lab-b', 'pr_xxxx', ['x1']],
      ['lab-c', null, ['c1']],
    ])
    expect(new Set(groups.map(g => g.key)).size).toBe(3)
  })

  it('keeps one peer in one group when its label differs between boards, and its key when the label changes', () => {
    const before = groupBoards([
      board('k1', { peerId: 'pr_aaaa', peerLabel: 'lab-a' }),
      board('k2', { peerId: 'pr_aaaa', peerLabel: 'lab-a（新）' }),
    ])
    expect(before.map(g => [g.label, g.hint, names(g.boards)])).toEqual([['lab-a', null, ['k1', 'k2']]])

    const after = groupBoards([board('k1', { peerId: 'pr_aaaa', peerLabel: 'lab-a（新）' })])
    expect(after[0]!.key).toBe(before[0]!.key)
    expect(after[0]!.label).toBe('lab-a（新）')
  })

  it('tells peers of different modules apart even with the same peer id', () => {
    const groups = groupBoards([
      board('m1', { moduleId: 'remote-peer', peerId: 'p1', peerLabel: 'lab' }),
      board('m2', { moduleId: 'other-remote', peerId: 'p1', peerLabel: 'lab-2' }),
    ])
    expect(groups.map(g => names(g.boards))).toEqual([['m1'], ['m2']])
  })

  it('groups boards of a module that sends no peer id by label', () => {
    const missing = { peerId: undefined as unknown as string }
    const groups = groupBoards([
      board('n1', { ...missing, peerLabel: 'lab-n' }),
      board('e1', { peerId: '', peerLabel: 'lab-n' }),
      board('n2', { ...missing, peerLabel: 'lab-m' }),
      board('p1', { peerId: 'pr_pppp', peerLabel: 'lab-n' }),
    ])
    expect(groups.map(g => [g.label, g.hint, names(g.boards)])).toEqual([
      ['lab-n', 'remote-peer', ['n1', 'e1']],
      ['lab-m', null, ['n2']],
      ['lab-n', 'pr_pppp', ['p1']],
    ])
  })

  it('keeps local boards apart from a peer labelled like the local group', () => {
    const groups = groupBoards([board('l1'), board('r1', { peerId: 'pr_rrrr', peerLabel: LOCAL_GROUP_LABEL })])
    expect(groups.map(g => [g.key === LOCAL_GROUP_KEY, g.hint, names(g.boards)])).toEqual([
      [true, null, ['l1']],
      [false, 'pr_rrrr', ['r1']],
    ])
  })
})
