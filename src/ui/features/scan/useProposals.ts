/** The pending proposals' names and operations, for `ProposalSection` and for an override of it. */
import { useState } from 'react'
import type { Proposal } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { defaultProposalName, PROPOSAL_KIND_LABELS, proposalNeedsName } from './scanText.ts'

/** One proposal, ready to show. */
export interface ProposalItem {
  proposal: Proposal
  /** 新板, 换板, 串口变化, … */
  kindLabel: string
  /** Whether it registers a new board, which needs a name. */
  needsName: boolean
  /** The name typed so far, or the one the scan suggests. */
  name: string
  onNameChange: (name: string) => void
  /** Whether 登记 can apply it: a new board needs a name. */
  canApply: boolean
  /** 忽略: rejects the proposal. */
  onIgnore: () => void
  /** 登记: applies the proposal, with the name for a new board. */
  onApply: () => void
}

export interface ProposalsView {
  items: ProposalItem[]
  /** Whether an operation of the page is running; every action waits for it. */
  busy: boolean
  /** Why 全部登记 cannot apply them all: a new board without a name; null when it can. */
  applyAllBlockedReason: string | null
  ignoreAll: () => void
  applyAll: () => void
}

export function useProposals(proposals: Proposal[]): ProposalsView {
  const { busy, run } = useShell()
  const [names, setNames] = useState<Record<string, string>>({})

  const valueOf = (item: Proposal) => (item.id in names ? names[item.id]! : defaultProposalName(item))
  const unnamedCount = proposals.filter(item => proposalNeedsName(item) && !valueOf(item).trim()).length
  const batchNames = Object.fromEntries(
    proposals
      .filter(proposalNeedsName)
      .map(item => [item.id, valueOf(item).trim()])
      .filter(([, value]) => !!value),
  )

  const items = proposals.map((proposal): ProposalItem => {
    const needsName = proposalNeedsName(proposal)
    const name = valueOf(proposal)
    return {
      proposal,
      kindLabel: PROPOSAL_KIND_LABELS[proposal.kind],
      needsName,
      name,
      onNameChange: value => setNames(prev => ({ ...prev, [proposal.id]: value })),
      canApply: !needsName || !!name.trim(),
      onIgnore: () => void run('已忽略', () => api.proposals([proposal.id], 'reject')),
      onApply: () => void run(
        '已登记',
        () => api.proposals([proposal.id], 'apply', needsName ? { [proposal.id]: name.trim() } : undefined),
      ),
    }
  })

  return {
    items,
    busy,
    applyAllBlockedReason: unnamedCount > 0 ? '先给新板子填好名称' : null,
    ignoreAll: () => void run('已全部忽略', () => api.proposals(proposals.map(i => i.id), 'reject')),
    applyAll: () => void run('已全部登记', () => api.proposals(proposals.map(i => i.id), 'apply', batchNames)),
  }
}
