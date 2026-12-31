/**
 * Type test, checked by `pnpm run typecheck` and never run: one override for each part of the history, scan and debug
 * pages and the shared components, written against `boardlab/ui` as a module would write it.
 */
import { createElement as h } from 'react'
import {
  builtin,
  defineFrontend,
  HistoryEntrySteps,
  ScanResultChips,
  summarizeScanRow,
  useConsoleStream,
  useHistoryPage,
  useProposals,
  useScanEvidence,
  useScanPage,
  type HistoryEntrySummaryProps,
  type ScanFinishedSectionProps,
} from '../src/ui/frontend/sdk.ts'

const Steps = builtin(HistoryEntrySteps)

function Summary({ entry }: HistoryEntrySummaryProps) {
  return h('strong', null, entry.title, entry.errorSummary ? h('em', null, entry.errorSummary) : null)
}

function Finished({ scan }: ScanFinishedSectionProps) {
  const evidence = useScanEvidence(scan.id)
  return h('section', null, scan.result.map(row => h(ScanResultChips, { key: row.slot, ...summarizeScanRow(row) })),
    h('button', { type: 'button', onClick: () => evidence.onToggle(true) }, evidence.loading ? '…' : String(evidence.items?.length ?? 0)))
}

export default defineFrontend({
  components: {
    HistoryHeader: () => h('h1', null, '历史'),
    HistoryToolbar: ({ query, onQueryChange, filterItems, filterLabel, filterActive }) =>
      h('input', { value: query, title: `${filterLabel} ${filterActive} ${filterItems.length}`, onChange: () => onQueryChange('') }),
    HistoryFilterMenu: ({ items, label, active }) => h('button', { className: active ? 'on' : '', onClick: () => items[0] }, label),
    HistoryActiveFilters: ({ labels, onReset }) => h('button', { onClick: onReset }, labels.join(' + ')),
    HistoryStatus: ({ error, retrying, onRetry }) => h('button', { disabled: retrying, onClick: onRetry }, error ?? '…'),
    HistoryEmpty: ({ filtering, onReset }) => (filtering ? h('button', { onClick: onReset }, '清除') : h('p', null, '无')),
    HistoryRecoveryNotice: ({ retrying, onRetry }) => h('button', { disabled: retrying, onClick: onRetry }, '重试'),
    HistoryLoadMore: ({ loading, onLoadMore }) => h('button', { disabled: loading, onClick: onLoadMore }, '更多'),
    HistoryDay: ({ group, isExpanded, onToggle }) =>
      h('ul', null, group.entries.map(entry => h('li', { key: entry.id, 'aria-expanded': isExpanded(entry.id), onClick: () => onToggle(entry.id) }, entry.title))),
    HistoryEntrySummary: Summary,
    HistoryEntrySteps: ({ steps }) => h('ol', null, steps.map(step => h('li', { key: step.key, className: step.fail ? 'bad' : '' }, step.action))),
    HistoryEntryDetail: ({ entry }) => h(Steps, { steps: entry.steps }),
    HistoryPage: () => {
      const page = useHistoryPage()
      return h('div', null, page.groups.length, page.filterLabel, page.loaded ? null : page.loadError)
    },

    ScanHeader: ({ sub }) => h('h1', null, '扫描', sub),
    ScanSlotSection: ({ slots, onToggleSlot, onOpenModules, action }) =>
      h('div', null, slots.map(item => h('button', { key: item.slot.slot, onClick: () => onToggleSlot(item.slot.slot) }, item.title)),
        h('button', { onClick: onOpenModules }, '模块'), action),
    ScanSlotRow: ({ item, onToggle }) =>
      h('label', null, h('input', { type: 'checkbox', checked: item.checked, disabled: item.disabled, onChange: onToggle }), item.title, item.meta, item.tone),
    ScanSlotsEmpty: ({ onOpenModules }) => h('button', { onClick: onOpenModules }, '去模块'),
    ScanAction: ({ running, busy, canStart, blockedReason, firmwareMissing, onStart, onCancel }) =>
      h('button', { disabled: busy || (!running && !canStart), title: blockedReason ?? undefined, onClick: running ? onCancel : onStart },
        firmwareMissing ? '!' : '扫描'),
    ProposalRow: ({ proposal, kindLabel, needsName, name, onNameChange, canApply, busy, onIgnore, onApply }) =>
      h('div', null, proposal.summary, kindLabel, needsName ? h('input', { value: name, onChange: () => onNameChange('x') }) : null,
        h('button', { disabled: busy, onClick: onIgnore }, '忽略'), h('button', { disabled: busy || !canApply, onClick: onApply }, '登记')),
    ProposalBatchActions: ({ busy, applyBlockedReason, onIgnoreAll, onApplyAll }) =>
      h('div', null, h('button', { disabled: busy, onClick: onIgnoreAll }, '全部忽略'),
        h('button', { disabled: busy || applyBlockedReason !== null, onClick: onApplyAll }, '全部登记')),
    ScanResultEmpty: () => h('p', null, '没有扫描'),
    ScanRunningSection: ({ scan }) => h('ol', null, scan.steps.map(step => h('li', { key: step.seq }, step.summary))),
    ScanFinishedSection: Finished,
    ScanResultRow: ({ row, summary }) => h('div', null, row.slot, summary.title, summary.chips.length, summary.flags.length),
    ScanResultChips: ({ chips, flags }) => h('ul', null, [...chips, ...flags].map(text => h('li', { key: text }, text))),
    ScanEvidence: ({ items, loading, onToggle }) =>
      h('details', { onToggle: () => onToggle(true) }, loading ? '…' : (items ?? []).map(item => h('pre', { key: item.at }, item.slot, item.body))),
    ScanPage: () => {
      const page = useScanPage()
      const proposals = useProposals(page.proposals)
      return h('div', null, page.selected.join(), proposals.items.length, h('button', { disabled: !page.canStart, onClick: page.start }, '开始'))
    },

    DebugSummary: ({ items, busy, onOpenSettings, onOpenModules }) =>
      h('div', null, items.length, h('button', { disabled: busy, onClick: onOpenSettings }, '设置'), h('button', { onClick: onOpenModules }, '模块')),
    DebugSection: ({ title, description, children }) => h('section', { title: description }, title, children),

    ConsoleBar: ({ status, statusText, dies, activeDie, onSelect, canSend }) =>
      h('div', { 'data-status': status }, statusText, dies.map(d => h('button', { key: d.die, onClick: () => onSelect(d.die) }, d.die === activeDie ? `[${d.die}]` : d.die)), canSend ? '可输入' : '只读'),
    ConsoleDieSwitcher: ({ dies, activeDie, onSelect }) => h('select', { value: activeDie, onChange: () => onSelect(dies[0]!.die) }),
    ConsoleOutput: ({ outputRef }) => h('pre', { ref: outputRef, className: 'mine' }),
    ConsoleInput: ({ value, onChange, onSubmit, disabled, placeholder }) =>
      h('form', { onSubmit: () => onSubmit() }, h('input', { value, disabled, placeholder, onChange: () => onChange('') })),
    Console: props => {
      const stream = useConsoleStream(props)
      return h('pre', { ref: stream.outputRef }, stream.statusText)
    },
    MenuOption: ({ item, itemRef, onChoose }) =>
      h('button', { ref: itemRef, type: 'button', role: 'menuitem', disabled: item.disabled, onClick: onChoose }, item.label, item.checked ? '✓' : null),
    MenuSectionLabel: ({ label }) => h('h4', null, label),
    DialogHeader: ({ title, description, onClose }) => h('header', null, title, description, h('button', { onClick: onClose }, '×')),
    SheetHeader: ({ title, subtitle, menuItems, onClose }) => h('header', null, title, subtitle, menuItems?.length, h('button', { onClick: onClose }, '×')),
    Toast: ({ item }) => h('p', { className: item.error ? 'bad' : '' }, item.text),
    DisclosureSummary: ({ summary, count }) => h('span', null, summary, count),
  },
})
