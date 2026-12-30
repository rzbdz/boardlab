import { afterEach, describe, expect, it } from 'vitest'
import { api, identity, identityHeaders, validIdentity } from '../src/ui/api.ts'

// The page reads its name from localStorage and sends it as X-Boards-User. A browser fetch rejects any header
// value outside ISO-8859-1 before the request leaves, and boardd ignores names outside NAME_PATTERN, so a stale
// value shared with another page on the same origin must never reach the request.

class MemoryStorage {
  private data = new Map<string, string>()
  getItem(key: string): string | null { return this.data.has(key) ? this.data.get(key)! : null }
  setItem(key: string, value: string): void { this.data.set(key, String(value)) }
  removeItem(key: string): void { this.data.delete(key) }
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const originalFetch = globalThis.fetch

afterEach(() => {
  // Clears a name kept in memory by a test whose storage refused it.
  installStorage()
  identity.set('')
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else Reflect.deleteProperty(globalThis, 'localStorage')
  globalThis.fetch = originalFetch
})

function installStorage(): MemoryStorage {
  const storage = new MemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  return storage
}

class BlockedStorage {
  getItem(): string | null { throw new DOMException('The operation is insecure.', 'SecurityError') }
  setItem(): void { throw new DOMException('The operation is insecure.', 'SecurityError') }
  removeItem(): void { throw new DOMException('The operation is insecure.', 'SecurityError') }
}

function installBlockedStorage(): void {
  Object.defineProperty(globalThis, 'localStorage', { value: new BlockedStorage(), configurable: true })
}

function installFetch(): Array<{ headers: Record<string, string> }> {
  const calls: Array<{ headers: Record<string, string> }> = []
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push({ headers: { ...(init?.headers as Record<string, string> | undefined) } })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return calls
}

describe('browser identity', () => {
  it.each(['张三', '潘俊中', 'a\nb', '名字'])('ignores the stored name %j instead of throwing in fetch', async stored => {
    const storage = installStorage()
    const calls = installFetch()
    storage.setItem('boards.user', stored)

    expect(identity.get()).toBe('')
    await expect(api.state()).resolves.toEqual({ ok: true })
    expect(calls[0].headers['X-Boards-User']).toBeUndefined()
  })

  it('sends a stored valid name as X-Boards-User', async () => {
    const storage = installStorage()
    const calls = installFetch()
    storage.setItem('boards.user', 'alice_1')

    expect(identity.get()).toBe('alice_1')
    await api.state()
    expect(calls[0].headers['X-Boards-User']).toBe('alice_1')
  })

  it('never keeps a name that cannot go in a header', () => {
    const storage = installStorage()
    identity.set('  张三  ')
    expect(storage.getItem('boards.user')).toBeNull()
    identity.set('  bob  ')
    expect(storage.getItem('boards.user')).toBe('bob')
    identity.set('')
    expect(storage.getItem('boards.user')).toBeNull()
  })

  it('rejects names boardd would ignore anyway', () => {
    expect(validIdentity('a b')).toBe('')
    expect(validIdentity('a'.repeat(41))).toBe('')
    expect(validIdentity('user:panjunzhong')).toBe('')
    expect(validIdentity('alice@example.com')).toBe('alice@example.com')
    installStorage()
    expect(identityHeaders()).toEqual({})
  })

  it('still sends requests when the browser blocks storage', async () => {
    installBlockedStorage()
    const calls = installFetch()

    expect(identity.get()).toBe('')
    await expect(api.state()).resolves.toEqual({ ok: true })
    expect(calls[0].headers['X-Boards-User']).toBeUndefined()
  })

  it('keeps a name the browser refused to store for the rest of the page', async () => {
    installBlockedStorage()
    const calls = installFetch()

    expect(() => identity.set('  carol  ')).not.toThrow()
    expect(identity.get()).toBe('carol')
    await api.state()
    expect(calls[0].headers['X-Boards-User']).toBe('carol')

    identity.set('')
    expect(identity.get()).toBe('')
    expect(identityHeaders()).toEqual({})
  })

  it('reads storage again once it accepts a name', () => {
    installBlockedStorage()
    identity.set('carol')
    const storage = installStorage()
    identity.set('dave')
    expect(storage.getItem('boards.user')).toBe('dave')
    storage.setItem('boards.user', 'erin')
    expect(identity.get()).toBe('erin')
  })
})
