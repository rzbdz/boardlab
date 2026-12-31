/** What the history page's 筛选 menu offers and how the chosen filters read: pure, for the page and its overrides. */
import type { MenuItem } from '../../components/index.ts'
import { historyBoards, type HistoryFilters } from './historyFilters.ts'
import type { HistoryEntry } from './historyModel.ts'

export const HISTORY_KIND_LABELS: Array<[HistoryEntry['kind'], string]> = [['lease', '使用板子'], ['action', '其他操作'], ['scan', '扫描']]

/** Every board the entries name, sorted. */
export function historyBoardOptions(entries: HistoryEntry[]): string[] {
  return [...new Set(entries.flatMap(historyBoards))].sort()
}

/** Every person or agent in the entries as `[actorKey, label]`, sorted by label. */
export function historyActorOptions(entries: HistoryEntry[]): Array<[string, string]> {
  const map = new Map<string, string>()
  for (const entry of entries) {
    if (!map.has(entry.actorKey)) map.set(entry.actorKey, entry.actorLabel)
  }
  return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
}

/** The chosen filters in words, search excluded: type, 只看失败, board, person. */
export function historyFilterLabels(filters: HistoryFilters, actorOptions: Array<[string, string]>): string[] {
  const labels: string[] = []
  if (filters.kind) labels.push(HISTORY_KIND_LABELS.find(([kind]) => kind === filters.kind)![1])
  if (filters.failed) labels.push('只看失败')
  if (filters.board) labels.push(filters.board)
  if (filters.actor) labels.push(actorOptions.find(([key]) => key === filters.actor)?.[1] ?? filters.actor)
  return labels
}

/** The 筛选 button's text: 筛选, the one chosen filter, or 筛选（n）. */
export function historyFilterButtonLabel(labels: string[]): string {
  if (labels.length === 0) return '筛选'
  if (labels.length === 1) return labels[0]!
  return `筛选（${labels.length}）`
}

/** The items of the 筛选 menu; `onChange` gets the filters to change. */
export function buildHistoryFilterMenu(
  filters: HistoryFilters,
  boardOptions: string[],
  actorOptions: Array<[string, string]>,
  onChange: (patch: Partial<HistoryFilters>) => void,
): MenuItem[] {
  const anyChosen = !!(filters.kind || filters.failed || filters.board || filters.actor)
  return [
    { kind: 'section', label: '按类型' },
    { label: '全部类型', checked: !filters.kind, onSelect: () => onChange({ kind: '' }) },
    ...HISTORY_KIND_LABELS.map(([kind, label]) => ({ label, checked: filters.kind === kind, onSelect: () => onChange({ kind }) })),
    { kind: 'separator' },
    { kind: 'section', label: '状态' },
    { label: '只看失败', checked: filters.failed, onSelect: () => onChange({ failed: !filters.failed }) },
    { kind: 'separator' },
    { kind: 'section', label: '按板子' },
    { label: '全部板子', checked: !filters.board, onSelect: () => onChange({ board: '' }) },
    ...boardOptions.map(name => ({
      label: name,
      checked: filters.board === name,
      onSelect: () => onChange({ board: filters.board === name ? '' : name }),
    })),
    { kind: 'separator' },
    { kind: 'section', label: '按人' },
    { label: '全部', checked: !filters.actor, onSelect: () => onChange({ actor: '' }) },
    ...actorOptions.map(([key, label]) => ({
      label,
      checked: filters.actor === key,
      onSelect: () => onChange({ actor: filters.actor === key ? '' : key }),
    })),
    ...(anyChosen ? [
      { kind: 'separator' as const },
      { label: '清除筛选', onSelect: () => onChange({ kind: '', failed: false, board: '', actor: '' }) },
    ] : []),
  ]
}
