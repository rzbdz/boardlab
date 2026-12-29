import type { SectionId } from './context.ts'

export function sectionHash(section: SectionId, subRoute = ''): string {
  return subRoute ? `#${section}/${subRoute}` : `#${section}`
}

export function visibleTabCount(widths: number[], available: number, more: number, gap: number): number {
  const total = widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap
  if (total <= available) return widths.length
  let used = more
  const firstHidden = widths.findIndex(width => {
    used += gap + width
    return used > available
  })
  return firstHidden < 0 ? widths.length : firstHidden
}
