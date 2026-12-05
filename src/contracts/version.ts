/**
 * Contract versions. A contract is named `lab.<thing>` and carries a `major.minor` version; a provider says what it
 * offers and a consumer says what it needs. Within one major version a change may only add fields and methods, so a
 * consumer that needs 1.2 can use a provider that offers 1.4, and never a provider of another major.
 *
 * A bare `@1` means "major 1, any minor": a module that only needs the shape can say so.
 */
export interface ParsedContract { name: string, major: number, minor: number }

const VERSION = /^([a-z][a-z0-9]*(?:\.[a-z0-9-]+)*)@(\d+)(?:\.(\d+))?$/

export function parseContract(text: string): ParsedContract {
  const match = VERSION.exec(text.trim())
  if (!match) throw new Error(`契约版本要写成 <名字>@<major>[.<minor>]，收到：${text}`)
  const minor = match[3] === undefined ? 0 : Number(match[3])
  if (!Number.isSafeInteger(Number(match[2])) || !Number.isSafeInteger(minor)) throw new Error(`契约版本不是合法数字：${text}`)
  return { name: match[1]!, major: Number(match[2]), minor }
}

/** The name a target and a provider meet on: every minor of one major resolves to the same contract. */
export function canonical(text: string): string {
  const parsed = parseContract(text)
  return `${parsed.name}@${parsed.major}`
}

export function sameMajor(left: string, right: string): boolean {
  const a = parseContract(left), b = parseContract(right)
  return a.name === b.name && a.major === b.major
}

/** Whether a provider that offers `provided` can serve a consumer that requires `required`. */
export function compatible(required: string, provided: string): boolean {
  const needed = parseContract(required), offered = parseContract(provided)
  return needed.name === offered.name && needed.major === offered.major && needed.minor <= offered.minor
}

/** `compatible`, as a check that throws: what a registry or a handshake runs before a module is used. */
export function checkCompatible(required: string, provided: string): ParsedContract {
  const needed = parseContract(required), offered = parseContract(provided)
  if (needed.name !== offered.name) throw new Error(`契约不同：要 ${needed.name}，给 ${offered.name}`)
  if (needed.major !== offered.major) throw new Error(`契约 ${needed.name} 的 major 不同：要 ${needed.major}，给 ${offered.major}`)
  if (needed.minor > offered.minor) throw new Error(`契约 ${needed.name} 的版本太低：要 ${needed.major}.${needed.minor}，给 ${offered.major}.${offered.minor}`)
  return offered
}
