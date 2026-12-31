/** Which market offer a module follows, shared by boardd's list of updates and the web page. */
import { compareSemver } from './semver.ts'
import type { MarketModuleSourceOffer } from './types.ts'

/** The source offering the newest version, or the first when several offer the same (the built-in source sorts first). */
export function newestOffer(sources: MarketModuleSourceOffer[]): MarketModuleSourceOffer {
  let best = sources[0]!
  for (const source of sources) {
    if (compareSemver(source.latestVersion, best.latestVersion) > 0) best = source
  }
  return best
}

/**
 * The offer an installed module updates from: its own source, or the newest offer for a module installed without
 * one. Undefined when its source no longer offers it.
 */
export function boundOffer(
  sources: MarketModuleSourceOffer[],
  sourceId: string | null | undefined,
): MarketModuleSourceOffer | undefined {
  if (sourceId) return sources.find(s => s.sourceId === sourceId)
  return sources.length ? newestOffer(sources) : undefined
}

/** The bound offer when it is newer than `currentVersion`, else null. */
export function moduleUpdateOffer(
  sources: MarketModuleSourceOffer[],
  sourceId: string | null | undefined,
  currentVersion: string,
): MarketModuleSourceOffer | null {
  const bound = boundOffer(sources, sourceId)
  return bound && compareSemver(bound.latestVersion, currentVersion) > 0 ? bound : null
}
