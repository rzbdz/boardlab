/** Pending scan proposals section: name field per new board, 忽略 / 登记, and batch actions when several. */
import type { Proposal } from '../../../shared/types.ts'
import { Button, Field, GroupedList, Panel, Row, SlotGlyph, shortenLinks } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { useProposals, type ProposalItem } from './useProposals.ts'

export interface ProposalSectionProps {
  /** The pending proposals; the section renders nothing without any. */
  proposals: Proposal[]
}

export interface ProposalRowProps extends ProposalItem {
  /** Whether an operation of the page is running; 忽略 and 登记 wait for it. */
  busy: boolean
}

export interface ProposalBatchActionsProps {
  busy: boolean
  /** Why 全部登记 cannot apply them all; null when it can. */
  applyBlockedReason: string | null
  onIgnoreAll: () => void
  onApplyAll: () => void
}

/** 全部忽略 and 全部登记, offered when there are several proposals. */
export const ProposalBatchActions = overridable('ProposalBatchActions', function ProposalBatchActions({
  busy,
  applyBlockedReason,
  onIgnoreAll,
  onApplyAll,
}: ProposalBatchActionsProps) {
  return (
    <div className="scan-batch-actions">
      <Button disabled={busy} onClick={onIgnoreAll}>
        全部忽略
      </Button>
      <Button
        variant="primary"
        disabled={busy || applyBlockedReason !== null}
        title={applyBlockedReason ?? undefined}
        onClick={onApplyAll}
      >
        全部登记
      </Button>
    </div>
  )
})

/** One proposal: the slot, what changed, a name field for a new board, 忽略 and 登记. */
export const ProposalRow = overridable('ProposalRow', function ProposalRow(props: ProposalRowProps) {
  const { proposal: item, kindLabel, needsName, name, onNameChange, canApply, busy, onIgnore, onApply } = props
  return (
    <Row className="scan-proposal-row" data-proposal-id={item.id}>
      <SlotGlyph label={item.slot ?? '·'} tone={item.kind === 'slot-empty' ? 'empty' : 'mine'} />
      <div className="scan-row-main">
        <div className="scan-row-title">{shortenLinks(item.summary)}</div>
        <div className="scan-row-meta">{kindLabel}</div>
      </div>
      <div className="scan-proposal-controls">
        {needsName && (
          <Field>
            <input
              className="input scan-name-input"
              value={name}
              onChange={event => onNameChange(event.target.value)}
              placeholder="板名，例如 mijia-dev"
              aria-label={`槽位 ${item.slot ?? ''} 的板名`}
            />
          </Field>
        )}
        <Button disabled={busy} onClick={onIgnore}>
          忽略
        </Button>
        <Button
          variant="primary"
          disabled={busy || !canApply}
          title={!canApply ? '先填写板名' : undefined}
          onClick={onApply}
        >
          登记
        </Button>
      </div>
    </Row>
  )
})

export const ProposalSection = overridable('ProposalSection', function ProposalSection({ proposals }: ProposalSectionProps) {
  const view = useProposals(proposals)

  if (!proposals.length) return null

  return (
    <section>
      <div className="scan-section-head">
        <div className="section-label">待处理建议</div>
        {proposals.length > 1 && (
          <ProposalBatchActions
            busy={view.busy}
            applyBlockedReason={view.applyAllBlockedReason}
            onIgnoreAll={view.ignoreAll}
            onApplyAll={view.applyAll}
          />
        )}
      </div>

      <Panel>
        <GroupedList>
          {view.items.map(item => <ProposalRow key={item.proposal.id} {...item} busy={view.busy} />)}
        </GroupedList>
      </Panel>
    </section>
  )
})
