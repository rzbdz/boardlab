/**
 * Holders: who holds a lock, waits in a queue or did something. The only place that parses or builds them
 * (see docs/identity.md). Pure code with no Node imports, so the server, the CLI and the page share it.
 *
 *   person  user:<name>[@<origin>[~<opaque>]]
 *   agent   agent:[<owner>:]<client>[/<session>][@<origin>[~<opaque>]]
 */

/** A whole holder is at most this long: enough for owner, client, a UUID session, an origin and the peer's opaque part. */
export const HOLDER_MAX = 256
/** The prefixes BoardLab accepted before holders had two kinds. The list is closed. */
export const LEGACY_CLIENTS: readonly string[] = ['claude', 'codex', 'mcp', 'dsh', 'workspace']

// A person's name and an agent's owner may contain `@` (`user:a@corp.com`); a client never does.
const NAME = '[A-Za-z0-9_.@-]{1,64}'
const CLIENT = '[A-Za-z0-9_.-]{1,64}'
const SESSION = '[A-Za-z0-9_.:/-]{1,128}'
// The peer module shortens or cleans a name part from another host and appends `~<12 hex digest>`.
const DIGEST = '~[0-9a-f]{12}'
const NAME_D = `(?:${NAME}|[A-Za-z0-9_.@-]{0,64}${DIGEST})`
const CLIENT_D = `(?:${CLIENT}|[A-Za-z0-9_.-]{0,64}${DIGEST})`
const SESSION_D = `(?:${SESSION}|[A-Za-z0-9_.-]{0,128}${DIGEST})`
const ORIGIN_TAIL = /^([A-Za-z0-9_.-]{1,64})(?:~([A-Za-z0-9_.~-]{1,128}))?$/
const NAME_RE = new RegExp(`^${NAME}$`)
const PERSON = { local: new RegExp(`^(${NAME})$`), remote: new RegExp(`^(${NAME_D})$`) }
const AGENT = {
  local: new RegExp(`^(?:(${NAME}):)?(${CLIENT})(?:/(${SESSION}))?$`),
  remote: new RegExp(`^(?:(${NAME_D}):)?(${CLIENT_D})(?:/(${SESSION_D}))?$`),
}

export type Holder =
  | { kind: 'person', name: string, origin?: string, opaque?: string }
  | { kind: 'agent', owner?: string, client: string, session?: string, origin?: string, opaque?: string }

export interface HolderContext {
  /**
   * The holder is shown for a board another host owns (`Board.remote`), whose lease and queue the peer module reports
   * as `user:a@<origin>`: the part after the last `@` is an origin even without the `~` part.
   */
  remote?: boolean
}

/** A holder that cannot be accepted; the message is Chinese and shows the correct form. */
export class HolderError extends Error {
  constructor(input: string, why?: string) {
    super(`持有人格式不对：${input}${why ? `（${why}）` : ''}。人用 user:<名字>，agent 用 agent:<主人>:<客户端>/<会话>，例如 user:troy、agent:troy:codex/s1`)
  }
}

const optional = <T extends object>(fields: T): T =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T

/**
 * The part after the last `@` is an origin when the holder carries a `~` part (the host's form, which no local name
 * can contain) or when it is shown for a remote board. Otherwise an `@` belongs to the name.
 */
function splitOrigin(body: string, context: HolderContext): { head: string, origin?: string, opaque?: string } {
  const at = body.lastIndexOf('@')
  if (at < 0 || !(context.remote || body.includes('~'))) return { head: body }
  const tail = body.slice(at + 1).match(ORIGIN_TAIL)
  return tail ? optional({ head: body.slice(0, at), origin: tail[1], opaque: tail[2] }) : { head: body }
}

/** The parts of a holder in its full form, or null. Strict: no trimming, no old spellings. */
export function parseHolder(holder: string, context: HolderContext = {}): Holder | null {
  if (typeof holder !== 'string' || holder.length > HOLDER_MAX) return null
  const colon = holder.indexOf(':')
  const prefix = holder.slice(0, colon)
  if (prefix !== 'user' && prefix !== 'agent') return null
  const { head, origin, opaque } = splitOrigin(holder.slice(colon + 1), context)
  const grammar = origin ? 'remote' : 'local'
  if (prefix === 'user') {
    const person = head.match(PERSON[grammar])
    return person ? optional({ kind: 'person' as const, name: person[1]!, origin, opaque }) : null
  }
  const agent = head.match(AGENT[grammar])
  return agent ? optional({ kind: 'agent' as const, owner: agent[1], client: agent[2]!, session: agent[3], origin, opaque }) : null
}

/** The full form of `holder`'s parts; throws HolderError when a part is not allowed. */
export function buildHolder(holder: Holder): string {
  const tail = holder.origin ? `@${holder.origin}${holder.opaque ? `~${holder.opaque}` : ''}` : ''
  const text = holder.kind === 'person'
    ? `user:${holder.name}${tail}`
    : `agent:${holder.owner ? `${holder.owner}:` : ''}${holder.client}${holder.session ? `/${holder.session}` : ''}${tail}`
  const parsed = parseHolder(text, { remote: Boolean(holder.origin) })
  if (!parsed || parsed.kind !== holder.kind || parsed.origin !== holder.origin || (holder.opaque && !holder.origin)) throw new HolderError(text)
  return text
}

export const isHolderName = (name: unknown): name is string => typeof name === 'string' && NAME_RE.test(name)
export const isHolder = (holder: string) => parseHolder(holder) !== null
/** Only a full-form `user:` holder is a person; anything else, including what cannot be parsed, is an agent. */
export const isPerson = (holder: string) => parseHolder(holder)?.kind === 'person'

/** A client or session name made from anything a program calls itself, for holders BoardLab generates. */
export function holderToken(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32)
  return cleaned || fallback
}

/** `claude:<rest>` as the agent it always meant, `agent:claude/<rest>`, or null. */
function fromLegacy(holder: string): string | null {
  const colon = holder.indexOf(':')
  const prefix = holder.slice(0, colon)
  return colon > 0 && LEGACY_CLIENTS.includes(prefix) ? `agent:${prefix}/${holder.slice(colon + 1)}` : null
}

/**
 * The full form of a holder given at an entry point. Agents without an owner get `owner` unless they come from
 * another host; old `claude:<id>`-style spellings become `agent:<owner>:claude/<id>`. Idempotent for one owner.
 */
export function normalizeHolder(input: string, owner?: string): string {
  const text = String(input ?? '').trim()
  if (!text) throw new HolderError(text, '为空')
  if (text.length > HOLDER_MAX) throw new HolderError(`${text.slice(0, 40)}…`, `超过 ${HOLDER_MAX} 个字符`)
  const colon = text.indexOf(':')
  const prefix = colon > 0 ? text.slice(0, colon) : ''
  if (prefix !== 'user' && prefix !== 'agent' && !LEGACY_CLIENTS.includes(prefix)) {
    throw new HolderError(text, prefix ? `不认识的前缀 ${prefix}:` : '缺少 user: 或 agent: 前缀')
  }
  const parsed = parseHolder(fromLegacy(text) ?? text)
  if (!parsed || (prefix === 'user') !== (parsed.kind === 'person')) throw new HolderError(text)
  if (parsed.kind === 'person' || parsed.owner || parsed.origin || !isHolderName(owner)) return buildHolder(parsed)
  return buildHolder({ ...parsed, owner })
}

/** Whether a stored holder uses one of the old prefixes (and so may be renamed to its full form). */
export const isLegacyHolder = (holder: string) => fromLegacy(holder) !== null

/** The other spellings a client may have used for this local full-form holder before, e.g. `claude:<id>`. */
export function legacySpellings(holder: string): string[] {
  const parsed = parseHolder(holder)
  if (!parsed || parsed.kind !== 'agent' || parsed.origin) return []
  const spellings = [buildHolder({ kind: 'agent', client: parsed.client, session: parsed.session })]
  if (parsed.session && LEGACY_CLIENTS.includes(parsed.client)) spellings.push(`${parsed.client}:${parsed.session}`)
  return spellings.filter(spelling => spelling !== holder)
}

export interface HolderDescription {
  kind: 'person' | 'agent'
  /** Short words for lists and sentences: 你, troy, a（lab-b）, 你的 codex, a 的 codex（lab-b）, 未知用户的 codex. */
  label: string
  /** The full holder string. */
  tooltip: string
  /** Who this is, without the session: two descriptions with the same key are the same actor in history and filters. */
  key: string
  /** A few characters of the session, to tell two runs of one client apart, or null. */
  sessionTag: string | null
  isYou: boolean
  /** An agent working for the viewer (on the viewer's host). */
  isYours: boolean
  isAgent: boolean
  /** Stored under an old prefix, so its owner is not known. */
  legacy: boolean
  /** The person's name, or the agent's owner and client, as shown (without a peer's digest). */
  name: string | null
  owner: string | null
  client: string | null
  origin: string | null
}

/** A name part as people read it: the peer module's `~<digest>` goes, the full string stays in the tooltip. */
const shown = (part: string) => part.replace(/~([0-9a-f]{12})$/, '') || `#${part.slice(-12, -6)}`
const sessionTag = (session?: string) => {
  if (!session) return null
  const text = shown(session)
  return text.length > 12 ? text.slice(0, 8) : text
}

/** How the page and the CLI show a holder to the viewer `you` (a person's full holder on this host). */
export function describeHolder(holder: string, you?: string, context: HolderContext = {}): HolderDescription {
  const legacyForm = fromLegacy(holder)
  const legacy = legacyForm !== null
  const parsed = parseHolder(legacyForm ?? holder, context)
  const base = { tooltip: holder, isYou: false, isYours: false, legacy, owner: null, client: null, origin: null, sessionTag: null }
  if (!parsed) return { ...base, kind: 'agent', label: holder, key: `?${holder}`, isAgent: true, name: null }
  const origin = parsed.origin ?? null
  const from = origin ? `（${origin}）` : ''
  const at = `@${origin ?? ''}~${parsed.opaque ?? ''}`
  if (parsed.kind === 'person') {
    const isYou = Boolean(you) && holder === you
    const name = shown(parsed.name)
    return { ...base, kind: 'person', label: isYou ? '你' : `${name}${from}`, key: `user:${parsed.name}${at}`, isYou, isAgent: false, name, origin }
  }
  const viewer = you ? parseHolder(you) : null
  const isYours = !origin && viewer?.kind === 'person' && !viewer.origin && viewer.name === parsed.owner
  const owner = parsed.owner ? shown(parsed.owner) : null
  const client = shown(parsed.client)
  const who = legacy ? '' : isYours ? '你的 ' : owner ? `${owner} 的 ` : '未知用户的 '
  return {
    ...base,
    kind: 'agent',
    label: `${who}${client}${from}`,
    key: legacy ? `legacy:${parsed.client}${at}` : `agent:${parsed.owner ?? ''}:${parsed.client}${at}`,
    sessionTag: sessionTag(parsed.session),
    isYours,
    isAgent: true,
    name: client,
    owner,
    client,
    origin,
  }
}

/** Labels for holders shown together (one board's holder and queue): runs of one client that would read the same get their session tag. */
export function holderLabels(holders: string[], you?: string, context: HolderContext = {}): Map<string, string> {
  const described = [...new Set(holders)].map(holder => describeHolder(holder, you, context))
  const counts = new Map<string, number>()
  for (const item of described) counts.set(item.label, (counts.get(item.label) ?? 0) + 1)
  return new Map(described.map(item => [
    item.tooltip,
    (counts.get(item.label) ?? 0) > 1 && item.sessionTag ? `${item.label} #${item.sessionTag}` : item.label,
  ]))
}
