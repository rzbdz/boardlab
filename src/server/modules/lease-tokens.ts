/**
 * Lease tokens boardd keeps for a person's lease on an external board, for modules that declare the `lease-tokens`
 * capability. The page and the CLI of a person name only the holder; with this, boardd adds the token the module
 * issued, under the same rule as `authorize()` for local boards: a person of this host may be matched by name, an
 * agent always presents its own token. A caller that brings a token keeps it, right or wrong.
 *
 * A token is kept only for the lease it came with: it is dropped when that lease ends through boardd (unlock), when
 * boardd grants the board to anybody else, when the module reports the board free, held by somebody else or under
 * another lease id, and when the module is uninstalled. A module that is restarting, disabled or does not report the
 * board for a while keeps it. Tokens live in the state database (mode 0600) and are never returned by any route.
 */
import type { DatabaseSync } from 'node:sqlite'
import { isPerson } from '../../shared/holder.ts'
import type { Board, Lease } from '../../shared/types.ts'

export const LEASE_TOKENS_CAPABILITY = 'lease-tokens'

interface Kept { holder: string, leaseId: string, token: string }

export class LeaseTokenStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS module_lease_tokens (
        module_id TEXT NOT NULL,
        board TEXT NOT NULL,
        holder TEXT NOT NULL,
        lease_id TEXT NOT NULL,
        token TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(module_id, board)
      );
    `)
  }

  get(moduleId: string, board: string): Kept | null {
    const row = this.db.prepare('SELECT holder, lease_id, token FROM module_lease_tokens WHERE module_id=? AND board=?').get(moduleId, board) as
      { holder: string, lease_id: string, token: string } | undefined
    return row ? { holder: row.holder, leaseId: row.lease_id, token: row.token } : null
  }

  put(moduleId: string, board: string, kept: Kept): void {
    this.db.prepare(`INSERT INTO module_lease_tokens(module_id, board, holder, lease_id, token, updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(module_id, board) DO UPDATE SET holder=excluded.holder, lease_id=excluded.lease_id, token=excluded.token, updated_at=excluded.updated_at`)
      .run(moduleId, board, kept.holder, kept.leaseId, kept.token, new Date().toISOString())
  }

  drop(moduleId: string, board: string): void {
    this.db.prepare('DELETE FROM module_lease_tokens WHERE module_id=? AND board=?').run(moduleId, board)
  }

  boards(moduleId: string): string[] {
    return (this.db.prepare('SELECT board FROM module_lease_tokens WHERE module_id=?').all(moduleId) as Array<{ board: string }>).map(row => row.board)
  }

  deleteModule(moduleId: string): void {
    this.db.prepare('DELETE FROM module_lease_tokens WHERE module_id=?').run(moduleId)
  }

  forModule(moduleId: string): ModuleLeaseTokens {
    return new ModuleLeaseTokens(this, moduleId)
  }
}

/** Whether `lease` is the lease `kept` was issued for: same holder, and the same id when both are known. */
function sameLease(kept: Kept, lease: Pick<Lease, 'holder' | 'id'> | null | undefined): boolean {
  return Boolean(lease) && lease!.holder === kept.holder && !(kept.leaseId && lease!.id && kept.leaseId !== lease!.id)
}

/**
 * One module's tokens, used by its bridge. Board lists are numbered by the sync that read them: a list from a sync that
 * began before a token was kept may predate its lease, so it never drops that token.
 */
export class ModuleLeaseTokens {
  /** Per board, how many syncs had begun when its token was kept (in this process). */
  private readonly keptAt = new Map<string, number>()

  constructor(private readonly store: LeaseTokenStore, readonly moduleId: string) {}

  private keep(board: string, kept: Kept, syncs: number): void {
    this.store.put(this.moduleId, board, kept)
    this.keptAt.set(board, syncs)
  }

  /**
   * A lock or steal through boardd returned `lease` to `holder`: keep a person's new token and drop any older one. An
   * answer without a token for the lease the kept token belongs to ("already yours") keeps it.
   */
  granted(board: string, holder: string, lease: Lease | null, token: string | null | undefined, syncs: number): void {
    if (!lease) return
    if (lease.holder === holder && isPerson(holder) && typeof token === 'string' && token) {
      this.keep(board, { holder, leaseId: typeof lease.id === 'string' ? lease.id : '', token }, syncs)
      return
    }
    const kept = this.store.get(this.moduleId, board)
    if (!token && lease.holder === holder && kept && sameLease(kept, lease)) return
    this.store.drop(this.moduleId, board)
  }

  /** The module promoted `holder` from the queue and sent its token with `lease-granted`; `lease` is the board's lease now. */
  promoted(board: string, holder: string, token: unknown, lease: Lease | null, syncs: number): void {
    if (typeof token !== 'string' || !token || !isPerson(holder) || lease?.holder !== holder) return
    this.keep(board, { holder, leaseId: lease.id ?? '', token }, syncs)
  }

  /** The lease ended through boardd. */
  released(board: string): void {
    this.store.drop(this.moduleId, board)
  }

  /** A board list from the sync numbered `sync`: drop tokens of boards that are free or under another lease. */
  observe(boards: Board[], sync: number): void {
    for (const name of this.store.boards(this.moduleId)) {
      if ((this.keptAt.get(name) ?? 0) >= sync) continue
      const board = boards.find(item => item.name === name)
      if (!board) continue
      const kept = this.store.get(this.moduleId, name)
      if (kept && !sameLease(kept, board.lease)) this.store.drop(this.moduleId, name)
    }
  }

  /** `caller` with the kept token when it is a person without a token who holds the board's current lease. */
  caller<T extends { holder: string, token?: string | null }>(board: string, caller: T, lease: Lease | null): T {
    if (caller.token || !isPerson(caller.holder)) return caller
    const kept = this.store.get(this.moduleId, board)
    if (!kept || kept.holder !== caller.holder || !sameLease(kept, lease)) return caller
    return { ...caller, token: kept.token }
  }
}
