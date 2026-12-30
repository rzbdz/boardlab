/** Boards page: segmented tabs (local / remote / empty slots), board cards grouped by host, board sheet and dialogs. */
import { useId, useMemo, useState } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import {
  Button,
  EmptyState,
  GroupedList,
  IconMore,
  inChinese,
  Menu,
  Panel,
  Row,
  Segmented,
  SlotGlyph,
  StatusDot,
  type SegmentedOption,
} from '../../components/index.ts'
import { boardActivationTab, boardConsoleAction, type BoardConsoleAction, type BoardSheetTab } from './boardConsole.ts'
import { boardCardAction, buildBoardMenu } from './boardMenu.ts'
import { BoardPromptDialog, type BoardPrompt } from './BoardPromptDialog.tsx'
import { BoardSheet } from './BoardSheet.tsx'
import { boardArtwork, boardCardInitials, boardCardPalette, getBoardRowMeta, groupBoards, holderOn } from './boardState.ts'

export function BoardsPage() {
  const { state, modules, you, busy, subRoute, run, confirm, navigate } = useShell()
  const [sheet, setSheet] = useState<{ boardName: string, tab: BoardSheetTab } | null>(null)
  const [prompt, setPrompt] = useState<BoardPrompt | null>(null)

  const localBoards = useMemo(
    () => state.boards.filter(b => !b.remote).sort((a, b) => (a.slot ?? Infinity) - (b.slot ?? Infinity)),
    [state.boards],
  )
  const remoteBoards = useMemo(
    () => state.boards
      .filter(b => !!b.remote)
      .sort((a, b) =>
        a.remote!.peerLabel.localeCompare(b.remote!.peerLabel)
        || (a.remote!.peerId ?? '').localeCompare(b.remote!.peerId ?? '')
        || ((a.remote!.remoteSlot ?? Infinity) - (b.remote!.remoteSlot ?? Infinity))
        || a.name.localeCompare(b.name),
      ),
    [state.boards],
  )
  const emptySlots = useMemo(
    () => state.slots.filter(slot => !localBoards.some(b => b.slot === slot.slot)).sort((a, b) => a.slot - b.slot),
    [state.slots, localBoards],
  )

  const tabOptions: Array<SegmentedOption<string>> = [
    { key: 'local', label: '本地槽位', count: localBoards.length },
    ...(remoteBoards.length > 0 ? [{ key: 'remote', label: '远端插槽', count: remoteBoards.length }] : []),
    ...(emptySlots.length > 0 ? [{ key: 'empty', label: '空槽位', count: emptySlots.length }] : []),
  ]

  const defaultView = localBoards.length === 0 && remoteBoards.length > 0 ? 'remote' : 'local'
  const requestedView = subRoute || defaultView
  const activeView = tabOptions.some(item => item.key === requestedView) ? requestedView : defaultView

  const setView = (next: string) => {
    navigate('boards', next === 'local' ? '' : next)
  }

  const shownBoards = activeView === 'remote' ? remoteBoards : localBoards

  const boardGroups = useMemo(() => groupBoards(shownBoards), [shownBoards])
  const groupIdBase = useId()

  const freeCount = state.boards.filter(b => !b.lease).length
  const mineCount = state.boards.filter(b => b.lease?.holder === you).length
  const summary = `${freeCount} 块空闲${mineCount ? `，你正在用 ${mineCount} 块` : ''}`

  const activeBoard = sheet ? state.boards.find(b => b.name === sheet.boardName) ?? null : null

  const buildMenu = (board: Board, consoleAction: BoardConsoleAction | null) => buildBoardMenu({
    board,
    slots: state.slots,
    you,
    busy,
    run,
    confirm,
    onPrompt: setPrompt,
    onOpenSheet: tab => setSheet({ boardName: board.name, tab }),
    consoleAction,
  })

  if (!state.slots.length && !state.boards.length) {
    return (
      <div>
        <div className="page-header">
          <div className="page-title-group">
            <h1 className="page-title">板子</h1>
          </div>
        </div>
        <Panel>
          <EmptyState
            title="还没有槽位和板子"
            description="请先到「模块」启用并配置带板子插槽功能的模块。"
            action={<Button variant="primary" onClick={() => navigate('modules')}>去模块</Button>}
          />
        </Panel>
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-title-group">
          <h1 className="page-title">板子</h1>
          <span className="page-sub">{summary}</span>
        </div>
        {state.proposals.length > 0 && (
          <Button variant="plain" onClick={() => navigate('scan')}>
            {state.proposals.length} 条扫描建议待确认
          </Button>
        )}
      </div>

      {tabOptions.length > 1 && (
        <div className="boards-toolbar">
          <Segmented label="槽位视图" options={tabOptions} value={activeView} onChange={setView} />
        </div>
      )}

      {activeView !== 'empty' ? (
        shownBoards.length > 0 ? (
          <div className="board-groups">
            {boardGroups.map((group, index) => <section key={group.key} className="board-group" aria-labelledby={`${groupIdBase}-${index}`}>
              <h2 className="board-group-heading" id={`${groupIdBase}-${index}`}>
                <span className="board-group-label">{group.label}</span>
                {group.hint && <span className="board-group-hint">{group.hint}</span>}
                <span className="board-group-count">{group.boards.length}</span>
              </h2>
              <div className="board-card-grid">
              {group.boards.map(board => {
                const meta = getBoardRowMeta(board, state.slots, you)
                const artwork = boardArtwork(board.product, board.soc)
                const consoleAction = boardConsoleAction(board, meta.canConsole, modules)
                const cardAction = boardCardAction(board, meta, consoleAction)
                const nextWaiter = board.waiters[0]
                const nextLabel = nextWaiter ? holderOn(board, nextWaiter.holder, you).label : null
                return (
                  <Row
                    key={board.name}
                    className="board-row board-card"
                    data-board={board.name}
                    onActivate={() => setSheet({ boardName: board.name, tab: boardActivationTab(meta.mine, consoleAction) })}
                  >
                    <div className={`board-card-art ${meta.tone} ${boardCardPalette(board)}`} aria-hidden="true">
                      <img src={artwork.icon} alt="" />
                      <span>{boardCardInitials(board, meta.glyphText)}</span>
                    </div>
                    <div className="board-main">
                      <div className="board-card-location">{board.remote?.peerLabel ?? '本机工作台'} · {meta.glyphText}</div>
                      <div className="board-name" title={board.name}>{board.name}</div>
                      <div className="board-meta" title={meta.secondaryLine}>{meta.secondaryLine}</div>
                    </div>
                    <StatusDot
                      tone={meta.tone === 'empty' ? 'other' : meta.tone}
                      label={meta.stateLabel}
                      title={meta.stateTooltip}
                      className="board-state"
                    />
                    <div className="board-actions" onClick={event => event.stopPropagation()}>
                      {cardAction === 'console' && consoleAction ? (
                        <Button
                          disabled={consoleAction.disabledReason !== null}
                          title={consoleAction.disabledReason ?? undefined}
                          onClick={() => setSheet({ boardName: board.name, tab: 'console' })}
                        >
                          {consoleAction.label}
                        </Button>
                      ) : cardAction === 'unlock' ? (
                        <Button
                          disabled={busy || !meta.canControl}
                          onClick={() => void run(nextLabel ? `已放锁，已交给${inChinese(nextLabel)}`.trimEnd() : '已放锁', () => api.unlock(board.name))}
                        >
                          {nextLabel ? `放锁给${inChinese(nextLabel)}`.trimEnd() : '放锁'}
                        </Button>
                      ) : cardAction === 'unqueue' ? (
                        <Button disabled={busy || !meta.canControl} onClick={() => void run('已退出排队', () => api.unqueue(board.name))}>
                          退出排队
                        </Button>
                      ) : cardAction === 'queue' ? (
                        <Button disabled={busy || !meta.canControl} onClick={() => setPrompt({ kind: 'queue', board })}>
                          排队
                        </Button>
                      ) : (
                        <Button variant="primary" disabled={busy || !meta.canControl} onClick={() => setPrompt({ kind: 'lock', board })}>
                          拿锁
                        </Button>
                      )}
                      <Menu
                        items={buildMenu(board, consoleAction)}
                        trigger={({ toggle, ref }) => (
                          <button
                            ref={ref}
                            type="button"
                            className="icon-btn"
                            aria-label={`${board.name} 更多操作`}
                            onClick={toggle}
                          >
                            <IconMore size={16} />
                          </button>
                        )}
                      />
                    </div>
                  </Row>
                )
              })}
              </div>
            </section>)}
          </div>
        ) : (
          <Panel>
            <EmptyState
              description={activeView === 'local' ? '还没有发现本地板子。' : '还没有远端板子。'}
              action={
                <Button variant="primary" onClick={() => navigate(activeView === 'local' ? 'scan' : 'modules')}>
                  {activeView === 'local' ? '去扫描' : '去模块'}
                </Button>
              }
            />
          </Panel>
        )
      ) : (
        <Panel>
          <GroupedList>
            {emptySlots.map(slot => (
              <Row key={slot.slot} className="board-row is-empty">
                <SlotGlyph label={slot.slot} tone="empty" />
                <div className="board-main">
                  <div className="board-name">槽位 {slot.slot} 空着</div>
                  <div className="board-meta">
                    {slot.label
                      ? `${slot.label}${slot.canFastboot ? '' : '，只能复位'}；接上板子后扫描即可登记`
                      : slot.canFastboot
                        ? '接上板子后扫描即可登记'
                        : '只能复位；接上板子后扫描即可登记'}
                  </div>
                </div>
                <div className="board-actions">
                  <Button variant="plain" onClick={() => navigate('scan')}>去扫描</Button>
                </div>
              </Row>
            ))}
          </GroupedList>
        </Panel>
      )}

      {activeBoard && sheet && (
        <BoardSheet
          board={activeBoard}
          tab={sheet.tab}
          onTabChange={nextTab => setSheet({ boardName: activeBoard.name, tab: nextTab })}
          onClose={() => setSheet(null)}
          onPrompt={setPrompt}
        />
      )}

      {prompt && (
        <BoardPromptDialog
          prompt={prompt}
          onClose={() => setPrompt(null)}
        />
      )}
    </div>
  )
}
