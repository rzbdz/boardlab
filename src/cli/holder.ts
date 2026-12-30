/** Who the CLI acts as, the lease tokens it keeps for that holder, and how it shows holders. */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname } from 'node:path'
import { describeHolder, holderLabels, legacySpellings, normalizeHolder } from '../shared/holder.ts'
import type { Board } from '../shared/types.ts'

/** `--as`, else `BOARDS_HOLDER`, else `user:$USER`, in full form; agents without an owner work for `$USER`. */
export function cliHolder(asFlag: string | undefined, env: NodeJS.ProcessEnv): string {
  const user = env.USER || userInfo().username
  return normalizeHolder(asFlag ?? env.BOARDS_HOLDER ?? `user:${user}`, user)
}

/** Lease tokens this user's CLI obtained, so later commands of the same holder can prove the lease. */
export class TokenStore {
  constructor(private readonly file: string) {}
  private read(): Record<string, string> { try { return JSON.parse(readFileSync(this.file, 'utf8')) } catch { return {} } }
  private write(data: Record<string, string>) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 })
    chmodSync(this.file, 0o600)
  }

  /** A token saved under an older spelling of the holder (such as `claude:<id>`) moves to the full form. */
  get(holder: string, board: string): string | null {
    const data = this.read()
    const key = `${holder} ${board}`
    if (data[key]) return data[key]
    const old = legacySpellings(holder).map(spelling => `${spelling} ${board}`).find(spelling => data[spelling])
    if (!old) return null
    data[key] = data[old]!
    delete data[old]
    this.write(data)
    return data[key]
  }

  set(holder: string, board: string, token: string | null) {
    const data = this.read()
    for (const spelling of legacySpellings(holder)) delete data[`${spelling} ${board}`]
    if (token) data[`${holder} ${board}`] = token; else delete data[`${holder} ${board}`]
    this.write(data)
  }
}

/** One board's holder and queue in words, relative to the CLI's own holder. */
export function leaseText(board: Board, you: string): string {
  const holders = [...(board.lease ? [board.lease.holder] : []), ...board.waiters.map(waiter => waiter.holder)]
  const labels = holderLabels(holders, you, { remote: Boolean(board.remote) })
  const queue = board.waiters.length ? `；排队：${board.waiters.map((waiter, index) => `${index + 1}. ${labels.get(waiter.holder)}`).join(' ')}` : ''
  const holder = board.lease ? labels.get(board.lease.holder)! : ''
  return board.lease ? `${holder}${/[A-Za-z0-9]$/.test(holder) ? ' ' : ''}使用中（${board.lease.purpose}）${queue}` : `空闲${queue}`
}

export const actorText = (actor: string, you: string) => actor === 'boardd' ? '系统' : describeHolder(actor, you).label
