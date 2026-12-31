/** Boards page: segmented tabs (local / remote / empty slots), board cards grouped by host, board sheet and dialogs. */
import { useId } from 'react'
import { GroupedList, Panel } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { BoardCard } from './BoardCard.tsx'
import { BoardHostGroup } from './BoardHostGroup.tsx'
import { BoardPromptDialog } from './BoardPromptDialog.tsx'
import { BoardSheet } from './BoardSheet.tsx'
import { BoardEmptySlotRow, BoardsNoBoards, BoardsNoSlots } from './BoardsEmpty.tsx'
import { BoardsHeader, BoardsTabs } from './BoardsHeader.tsx'
import { emptySlotHint } from './boardsView.ts'
import { useBoardsPage } from './useBoardsPage.ts'

export const BoardsPage = overridable('BoardsPage', function BoardsPage() {
  const page = useBoardsPage()
  const groupIdBase = useId()

  if (page.empty) {
    return (
      <div>
        <BoardsHeader proposals={0} onOpenProposals={page.openScan} />
        <BoardsNoSlots onOpenModules={page.openModules} />
      </div>
    )
  }

  return (
    <div>
      <BoardsHeader summary={page.summary} proposals={page.proposals} onOpenProposals={page.openScan} />

      {page.tabs.length > 1 && <BoardsTabs tabs={page.tabs} value={page.view} onChange={page.setView} />}

      {page.view !== 'empty' ? (
        page.boards.length > 0 ? (
          <div className="board-groups">
            {page.groups.map((group, index) => (
              <BoardHostGroup key={group.key} group={group} headingId={`${groupIdBase}-${index}`}>
                {group.boards.map(board => <BoardCard key={board.name} {...page.card(board)} />)}
              </BoardHostGroup>
            ))}
          </div>
        ) : (
          <BoardsNoBoards view={page.view} onOpenScan={page.openScan} onOpenModules={page.openModules} />
        )
      ) : (
        <Panel>
          <GroupedList>
            {page.emptySlots.map(slot => (
              <BoardEmptySlotRow key={slot.slot} slot={slot} hint={emptySlotHint(slot)} onOpenScan={page.openScan} />
            ))}
          </GroupedList>
        </Panel>
      )}

      {page.sheet && (
        <BoardSheet
          board={page.sheet.board}
          tab={page.sheet.tab}
          onTabChange={page.setSheetTab}
          onClose={page.closeSheet}
          onPrompt={page.openPrompt}
        />
      )}

      {page.prompt && <BoardPromptDialog prompt={page.prompt} onClose={page.closePrompt} />}
    </div>
  )
})
