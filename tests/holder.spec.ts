import { describe, expect, it } from 'vitest'
import {
  buildHolder,
  describeHolder,
  HOLDER_MAX,
  HolderError,
  holderLabels,
  isLegacyHolder,
  isPerson,
  legacySpellings,
  normalizeHolder,
  parseHolder,
} from '../src/shared/holder.ts'

describe('holders', () => {
  it('fills in what the design table says, for the caller', () => {
    expect(normalizeHolder('agent:codex/s1', 'troy')).toBe('agent:troy:codex/s1')
    expect(normalizeHolder('agent:nightly', 'troy')).toBe('agent:troy:nightly')
    for (const prefix of ['claude', 'codex', 'mcp', 'dsh', 'workspace']) {
      expect(normalizeHolder(`${prefix}:x1`, 'troy')).toBe(`agent:troy:${prefix}/x1`)
    }
    expect(normalizeHolder('mcp:troy-4242', 'troy')).toBe('agent:troy:mcp/troy-4242')
    expect(normalizeHolder('workspace:proj/member', 'troy')).toBe('agent:troy:workspace/proj/member')
    expect(() => normalizeHolder('gemini:x', 'troy')).toThrow(HolderError)
    expect(() => normalizeHolder('gemini:x', 'troy')).toThrow(/不认识的前缀 gemini:.*agent:<主人>:<客户端>\/<会话>/)
    expect(() => normalizeHolder('troy', 'troy')).toThrow(/缺少 user: 或 agent: 前缀/)
  })

  it('keeps full forms, people and holders without a known owner as they are', () => {
    expect(normalizeHolder('user:troy', 'someone')).toBe('user:troy')
    expect(normalizeHolder('agent:troy:codex/session-123', 'b')).toBe('agent:troy:codex/session-123')
    expect(normalizeHolder('agent:codex/s1')).toBe('agent:codex/s1')
    expect(normalizeHolder('agent:codex/s1', 'not a name')).toBe('agent:codex/s1')
    expect(normalizeHolder('claude:x')).toBe('agent:claude/x')
  })

  it('never gives a holder from another host a local owner', () => {
    expect(normalizeHolder('agent:codex/s2@lab-b~n_1~tk_2', 'troy')).toBe('agent:codex/s2@lab-b~n_1~tk_2')
    expect(normalizeHolder('agent:a:codex/s2@lab-b~n_1~tk_2', 'troy')).toBe('agent:a:codex/s2@lab-b~n_1~tk_2')
    // Without the host's `~` part an `@` is no origin, and a session cannot contain one.
    expect(() => normalizeHolder('agent:codex/s2@lab-b', 'troy')).toThrow(HolderError)
    expect(normalizeHolder('claude:x@lab-b~n_1~tk_2', 'troy')).toBe('agent:claude/x@lab-b~n_1~tk_2')
    expect(normalizeHolder('user:a@lab-b~n_1~tk_2', 'troy')).toBe('user:a@lab-b~n_1~tk_2')
  })

  it('is idempotent', () => {
    const inputs = ['user:b', 'agent:codex/s1', 'agent:nightly', 'claude:x', 'mcp:troy-1', 'agent:b:codex/s1', 'user:a@lab-b',
      'agent:a:codex/s2@lab-b~n_7c1e~tk_41d0', 'claude:x@lab~n~tk', ' user:x ']
    for (const owner of ['troy', undefined]) {
      for (const input of inputs) {
        const once = normalizeHolder(input, owner)
        expect(normalizeHolder(once, owner)).toBe(once)
        expect(parseHolder(once)).not.toBeNull()
      }
    }
  })

  it('parses both kinds into their parts', () => {
    expect(parseHolder('user:troy')).toEqual({ kind: 'person', name: 'troy' })
    expect(parseHolder('agent:troy:codex/session-123')).toEqual({ kind: 'agent', owner: 'troy', client: 'codex', session: 'session-123' })
    expect(parseHolder('agent:codex/s1')).toEqual({ kind: 'agent', client: 'codex', session: 's1' })
    expect(parseHolder('agent:troy:nightly')).toEqual({ kind: 'agent', owner: 'troy', client: 'nightly' })
    expect(parseHolder('agent:a:codex/s2@lab-b~n_1~tk_2')).toEqual({ kind: 'agent', owner: 'a', client: 'codex', session: 's2', origin: 'lab-b', opaque: 'n_1~tk_2' })
    expect(parseHolder('claude:x')).toBeNull()
    expect(buildHolder({ kind: 'agent', owner: 'a', client: 'codex', session: 's2', origin: 'lab-b', opaque: 'n_1~tk_2' })).toBe('agent:a:codex/s2@lab-b~n_1~tk_2')
    expect(buildHolder({ kind: 'agent', owner: 'a', client: 'codex', session: 's2', origin: 'lab-b' })).toBe('agent:a:codex/s2@lab-b')
    expect(() => buildHolder({ kind: 'person', name: 'a', opaque: 'x' })).toThrow(HolderError)
    expect(() => buildHolder({ kind: 'person', name: 'a b' })).toThrow(HolderError)
  })

  it('keeps the four actors apart', () => {
    const four = ['user:b', 'agent:b:codex/s1', 'user:a@lab-b~n_1~tk_2', 'agent:a:codex/s2@lab-b~n_1~tk_2']
    expect(four.map(holder => normalizeHolder(holder, 'b'))).toEqual(four)
    expect(four.map(isPerson)).toEqual([true, false, true, false])
    expect(new Set(four.map(holder => describeHolder(holder).key)).size).toBe(4)
    expect(new Set(four.map(holder => describeHolder(holder, 'user:b').label)).size).toBe(4)
  })

  it('reads an origin from the host form, and from the plain form only on a remote board', () => {
    const remote = { remote: true }
    expect(parseHolder('user:a@lab-b~n_7c1e~tk_41d0')).toEqual({ kind: 'person', name: 'a', origin: 'lab-b', opaque: 'n_7c1e~tk_41d0' })
    expect(parseHolder('user:a@lab-b~n_7c1e~tk_41d0', remote)).toEqual(parseHolder('user:a@lab-b~n_7c1e~tk_41d0'))
    expect(parseHolder('user:a@lab-b')).toEqual({ kind: 'person', name: 'a@lab-b' })
    expect(parseHolder('user:a@lab-b', remote)).toEqual({ kind: 'person', name: 'a', origin: 'lab-b' })
    expect(parseHolder('agent:a:codex/s2@lab-b')).toBeNull()
    expect(parseHolder('agent:a:codex/s2@lab-b', remote)).toEqual({ kind: 'agent', owner: 'a', client: 'codex', session: 's2', origin: 'lab-b' })
    // This node's own holders come back from the peer module exactly as they were: no `@`, no origin.
    expect(parseHolder('agent:b:codex/s1', remote)).toEqual({ kind: 'agent', owner: 'b', client: 'codex', session: 's1' })
    for (const bad of ['user:a~n_1', 'user:a@lab-b~', 'agent:codex/s1~x', 'user:a@lab b~n_1', 'user:a@lab-b~n 1']) {
      expect(parseHolder(bad)).toBeNull()
      expect(parseHolder(bad, remote)).toBeNull()
    }
  })

  it('lets names contain @ and splits an origin at the last @', () => {
    const remote = { remote: true }
    expect(parseHolder('user:alice@example.com')).toEqual({ kind: 'person', name: 'alice@example.com' })
    expect(normalizeHolder('user:alice@example.com', 'troy')).toBe('user:alice@example.com')
    expect(isPerson('user:alice@example.com')).toBe(true)
    expect(parseHolder('agent:a@corp.com:codex/s1')).toEqual({ kind: 'agent', owner: 'a@corp.com', client: 'codex', session: 's1' })
    expect(parseHolder('agent:a@corp.com:codex/s1', remote)).toEqual({ kind: 'agent', owner: 'a@corp.com', client: 'codex', session: 's1' })
    expect(normalizeHolder('agent:a@corp.com:codex/s1', 'troy')).toBe('agent:a@corp.com:codex/s1')
    expect(parseHolder('user:a@corp.com@lab-b', remote)).toEqual({ kind: 'person', name: 'a@corp.com', origin: 'lab-b' })
    expect(parseHolder('agent:a@corp.com:codex/s1@lab-b', remote)).toEqual({ kind: 'agent', owner: 'a@corp.com', client: 'codex', session: 's1', origin: 'lab-b' })
    expect(parseHolder('agent:a:c@x/s1')).toBeNull()
    expect(() => normalizeHolder('claude:x@y@z', 'troy')).toThrow(HolderError)
    expect(normalizeHolder('claude:x@lab~n_1~tk_2', 'troy')).toBe('agent:claude/x@lab~n_1~tk_2')
  })

  it('reads the digest the peer module puts on a cleaned or shortened name part, only with an origin', () => {
    const person = 'user:a_corp.com~5e9dce465b4c@lab-b~n_1~tk_1'
    expect(parseHolder(person)).toEqual({ kind: 'person', name: 'a_corp.com~5e9dce465b4c', origin: 'lab-b', opaque: 'n_1~tk_1' })
    expect(normalizeHolder(person, 'troy')).toBe(person)
    expect(isPerson(person)).toBe(true)
    const agent = 'agent:o~0123456789ab:c~0123456789ab/s~0123456789ab@lab~n_1~tk_1'
    expect(parseHolder(agent)).toEqual({ kind: 'agent', owner: 'o~0123456789ab', client: 'c~0123456789ab', session: 's~0123456789ab', origin: 'lab', opaque: 'n_1~tk_1' })
    expect(parseHolder('user:a_corp.com~5e9dce465b4c@lab-b', { remote: true })).toMatchObject({ name: 'a_corp.com~5e9dce465b4c', origin: 'lab-b' })
    // Locally a `~` is never part of a name, as the peer module counts people: `user:<name>` without whitespace, `~`, `:` or `/`.
    for (const bad of ['user:a~5e9dce465b4c', 'user:a:b', 'user:a/b', 'agent:c~0123456789ab/s1']) {
      expect(parseHolder(bad)).toBeNull()
      expect(isPerson(bad)).toBe(false)
      expect(() => normalizeHolder(bad, 'troy')).toThrow(HolderError)
    }
  })

  it('cannot be made to look like a person', () => {
    expect(parseHolder('agent:user:x')).toEqual({ kind: 'agent', owner: 'user', client: 'x' })
    expect(isPerson('agent:user:x')).toBe(false)
    expect(isPerson('USER:x')).toBe(false)
    expect(() => normalizeHolder('USER:x', 'troy')).toThrow(/不认识的前缀 USER:/)
    expect(isPerson(' user:x')).toBe(false)
    expect(isPerson('user:x ')).toBe(false)
    expect(isPerson('user:x\n')).toBe(false)
    expect(normalizeHolder(' user:x\n')).toBe('user:x')
    for (const bad of ['user: x', 'user:x y', 'user:x\ty', 'user:x\ny', 'agent:a b', 'user:', 'agent:', 'user:张三']) {
      expect(() => normalizeHolder(bad, 'troy')).toThrow(HolderError)
      expect(isPerson(bad)).toBe(false)
    }
    // Unparseable text is shown as an agent, never as a person.
    expect(describeHolder('user:a b')).toMatchObject({ kind: 'agent', isAgent: true, label: 'user:a b' })
  })

  it('allows an owner, a client, a UUID session, an origin and an opaque part, and no more than HOLDER_MAX', () => {
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const long = `agent:${'o'.repeat(40)}:${'c'.repeat(24)}/${uuid}@${'l'.repeat(24)}~n_${'1'.repeat(16)}~tk_${'2'.repeat(16)}`
    expect(parseHolder(long)).not.toBeNull()
    expect(normalizeHolder(`claude:${uuid}`, 'o'.repeat(64))).toBe(`agent:${'o'.repeat(64)}:claude/${uuid}`)
    expect(parseHolder(`user:${'n'.repeat(64)}`)).not.toBeNull()
    expect(parseHolder(`user:${'n'.repeat(65)}`)).toBeNull()
    expect(parseHolder(`agent:c/${'s'.repeat(128)}`)).not.toBeNull()
    expect(parseHolder(`agent:c/${'s'.repeat(129)}`)).toBeNull()
    const tooLong = `agent:${'o'.repeat(64)}:${'c'.repeat(64)}/${'s'.repeat(128)}`
    expect(tooLong.length).toBeGreaterThan(HOLDER_MAX)
    expect(parseHolder(tooLong)).toBeNull()
    expect(() => normalizeHolder(tooLong)).toThrow(/超过 256 个字符/)
  })

  it('knows the old spellings of a local holder', () => {
    expect(isLegacyHolder('claude:x')).toBe(true)
    expect(isLegacyHolder('agent:x')).toBe(false)
    expect(isLegacyHolder('user:x')).toBe(false)
    expect(legacySpellings('agent:troy:claude/x')).toEqual(['agent:claude/x', 'claude:x'])
    expect(legacySpellings('agent:troy:nightly')).toEqual(['agent:nightly'])
    expect(legacySpellings('agent:claude/x')).toEqual(['claude:x'])
    expect(legacySpellings('user:troy')).toEqual([])
    expect(legacySpellings('agent:a:claude/x@lab-b')).toEqual([])
  })
})

describe('holder descriptions', () => {
  const you = 'user:b'

  it('drops the digest when showing a name, and keeps it apart when grouping', () => {
    const digested = 'user:a_corp.com~5e9dce465b4c@lab-b~n_1~tk_1'
    expect(describeHolder(digested, you)).toMatchObject({ label: 'a_corp.com（lab-b）', tooltip: digested })
    expect(describeHolder(digested).key).not.toBe(describeHolder('user:a_corp.com@lab-b~n_1~tk_1').key)
    expect(describeHolder('agent:o~0123456789ab:c~0123456789ab/s~0123456789ab@lab~n_1~tk_1', you)).toMatchObject({ label: 'o 的 c（lab）', sessionTag: 's' })
    expect(describeHolder('user:~5e9dce465b4c@lab~n_1~tk_1', you).label).toBe('#5e9dce（lab）')
    expect(describeHolder('user:a_corp.com~5e9dce465b4c@lab-b', you, { remote: true }).label).toBe('a_corp.com（lab-b）')
  })

  it('shows a person whose name has @ unchanged, except on a remote board', () => {
    expect(describeHolder('user:a@corp.com', you).label).toBe('a@corp.com')
    expect(describeHolder('user:a@corp.com', 'user:a@corp.com').label).toBe('你')
    expect(describeHolder('agent:a@corp.com:codex/s1', 'user:a@corp.com').label).toBe('你的 codex')
    expect(describeHolder('user:a@lab-b', you, { remote: true }).label).toBe('a（lab-b）')
    expect(describeHolder('agent:a@corp.com:codex/s1@lab-b', you, { remote: true }).label).toBe('a@corp.com 的 codex（lab-b）')
    expect(describeHolder('user:a@lab-b', you).key).not.toBe(describeHolder('user:a@lab-b', you, { remote: true }).key)
  })

  it('says who acted, relative to the viewer', () => {
    expect(describeHolder('user:b', you)).toMatchObject({ kind: 'person', label: '你', isYou: true, isAgent: false })
    expect(describeHolder('user:lin', you)).toMatchObject({ label: 'lin', isYou: false })
    expect(describeHolder('agent:b:codex/s1', you)).toMatchObject({ kind: 'agent', label: '你的 codex', isYours: true, owner: 'b', client: 'codex' })
    expect(describeHolder('agent:lin:codex/s1', you)).toMatchObject({ label: 'lin 的 codex', isYours: false })
    expect(describeHolder('agent:codex/s1', you)).toMatchObject({ label: '未知用户的 codex', owner: null })
    expect(describeHolder('user:a@lab-b~n_1~tk_2', you)).toMatchObject({ label: 'a（lab-b）', origin: 'lab-b', tooltip: 'user:a@lab-b~n_1~tk_2' })
    expect(describeHolder('agent:a:codex/s2@lab-b~n_1~tk_2', you)).toMatchObject({ label: 'a 的 codex（lab-b）' })
    // b on another host is not the viewer, nor is b's agent there the viewer's.
    expect(describeHolder('user:b@lab-b', you, { remote: true })).toMatchObject({ label: 'b（lab-b）', isYou: false })
    expect(describeHolder('agent:b:codex/s1@lab-b', you, { remote: true })).toMatchObject({ label: 'b 的 codex（lab-b）', isYours: false })
    expect(describeHolder('agent:b:codex/s1@lab-b~n_1~tk_2', you)).toMatchObject({ label: 'b 的 codex（lab-b）', isYours: false })
    for (const holder of ['user:a@lab-b~n_1~tk_2', 'agent:a:codex/s2@lab-b~n_1~tk_2']) expect(describeHolder(holder, you).label).not.toContain('~')
  })

  it('shows old records without inventing an owner', () => {
    expect(describeHolder('claude:abc', you)).toMatchObject({ kind: 'agent', label: 'claude', legacy: true, owner: null, tooltip: 'claude:abc' })
    expect(describeHolder('mcp:troy-42', you)).toMatchObject({ label: 'mcp', owner: null })
    expect(describeHolder('claude:x@lab-b~n_1~tk_2', you)).toMatchObject({ label: 'claude（lab-b）', legacy: true })
    expect(describeHolder('boardd')).toMatchObject({ label: 'boardd', isAgent: true })
  })

  it('groups runs of one client and keeps people and owners apart', () => {
    expect(describeHolder('agent:b:codex/s1').key).toBe(describeHolder('agent:b:codex/s2').key)
    expect(describeHolder('agent:b:codex/s1').key).not.toBe(describeHolder('agent:lin:codex/s1').key)
    expect(describeHolder('agent:b:codex/s1').key).not.toBe(describeHolder('agent:b:codex/s1@lab-b~n_1~tk_2').key)
    expect(describeHolder('agent:b:codex/s1@lab-b~n_1~tk_2').key).not.toBe(describeHolder('agent:b:codex/s1@lab-b~n_9~tk_9').key)
    expect(describeHolder('agent:b:codex/s1').key).not.toBe(describeHolder('agent:codex/s1').key)
    expect(describeHolder('user:a').key).not.toBe(describeHolder('user:a@lab-b~n_1~tk_2').key)
    expect(describeHolder('claude:x').key).not.toBe(describeHolder('agent:b:claude/x').key)
  })

  it('tells two runs of one client apart when they appear together', () => {
    const first = 'agent:b:claude/abac95e5-77e2-4c1b-9d0f-3a6b5c8e1f20'
    const second = 'agent:b:claude/5d3e7f10-0c4a-4e8b-a1f2-6b9d2c7e4a33'
    const labels = holderLabels([first, 'user:lin', second], you)
    expect(labels.get(first)).toBe('你的 claude #abac95e5')
    expect(labels.get(second)).toBe('你的 claude #5d3e7f10')
    expect(labels.get('user:lin')).toBe('lin')
    expect(holderLabels([first, 'user:lin'], you).get(first)).toBe('你的 claude')
    expect(describeHolder(first).sessionTag).toBe('abac95e5')
    expect(describeHolder('agent:b:mcp/troy-42').sessionTag).toBe('troy-42')
  })
})
