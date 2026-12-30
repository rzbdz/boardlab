/** Right inset Sheet for a board: 概览 / 控制台 / 日志 / 连接. */
import { useEffect } from 'react'
import type { Board } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import {
  Button,
  Console,
  KvList,
  beforeChinese,
  inChinese,
  Sheet,
  formatShortClock,
  shortLink,
  type KvItem,
} from '../../components/index.ts'
import { boardConsoleTabs, boardDetailStage, resolveBoardConsole, resolveBoardSheetTab, type BoardSheetTab } from './boardConsole.ts'
import { offersBoardLogs } from './boardLog.ts'
import { buildBoardMenu } from './boardMenu.ts'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import { BOARD_MODE_LABEL, boardArtwork, boardCardInitials, boardControlLabel, getBoardRowMeta, holderOn } from './boardState.ts'
import { ModuleConsoleFrame } from './ModuleConsoleFrame.tsx'
import { BoardLogs } from './BoardLogs.tsx'

export function BoardSheet({
  board,
  tab,
  onTabChange,
  onClose,
  onPrompt,
}: {
  board: Board
  tab: BoardSheetTab
  onTabChange: (tab: BoardSheetTab) => void
  onClose: () => void
  onPrompt: (prompt: BoardPrompt) => void
}) {
  const { state, modules, you, busy, run, toast, confirm, refresh } = useShell()
  const meta = getBoardRowMeta(board, state.slots, you)
  const artwork = boardArtwork(board.product, board.soc)
  const consoleTabs = boardConsoleTabs(modules, meta.canConsole)
  const resolvedConsole = resolveBoardConsole(consoleTabs, tab)
  const logsOffered = offersBoardLogs(board)
  const effectiveTab = resolveBoardSheetTab(tab, consoleTabs, logsOffered)
  const stage = boardDetailStage(effectiveTab)

  // A 日志 tab that cannot be read any more stays on 概览 instead of coming back by itself.
  useEffect(() => {
    if (tab === 'logs' && !logsOffered) onTabChange('overview')
  }, [tab, logsOffered, onTabChange])
  const nextWaiter = board.waiters[0]
  const nextLabel = nextWaiter ? holderOn(board, nextWaiter.holder, you).label : null

  const menuItems = buildBoardMenu({
    board,
    slots: state.slots,
    you,
    busy,
    run,
    confirm,
    onPrompt,
    excludePrimary: true,
  })

  const subtitle = board.remote
    ? `${board.product ?? '型号未知'}，远端 ${board.remote.peerLabel}${board.remote.remoteSlot !== null ? `，槽位 ${board.remote.remoteSlot}` : ''}`
    : `${board.product ?? '型号未知'}，槽位 ${board.slot ?? '—'}`

  const holder = board.lease ? holderOn(board, board.lease.holder, you) : null
  const overviewItems: KvItem[] = [
    {
      label: '状态',
      value: board.lease && holder
        ? `${beforeChinese(holder.label)}在用（自 ${formatShortClock(board.lease.startedAt)}）`
        : '空闲',
      title: holder?.tooltip,
    },
    ...(board.lease ? [{ label: '用途', value: board.lease.purpose || '未填写' }] : []),
    { label: '模式', value: BOARD_MODE_LABEL[board.mode] },
    ...(meta.problem ? [{ label: '异常', value: meta.problem, problem: true }] : []),
  ]

  const connItems: KvItem[] = [
    { label: '控制方式', value: boardControlLabel(board, meta.slot, modules) },
  ]
  if (!board.chips.length) {
    connItems.push({ label: '串口', value: '没有登记串口', problem: true })
  } else {
    for (const chip of board.chips) {
      const prefix = board.chips.length > 1 ? `${chip.die} ` : ''
      const serialText = board.remote
        ? (chip.online ? '远端串口' : '离线')
        : chip.serialPath
          ? shortLink(chip.serialPath)
          : '—'
      const serialIssue = !chip.online
        ? '（没连上）'
        : chip.gateError
          ? '（闸门未生效）'
          : ''
      connItems.push({
        label: `${prefix}串口`,
        value: `${serialText}${serialIssue}`,
        mono: true,
        problem: !chip.online || !!chip.gateError,
        title: chip.gateError ?? chip.serialPath ?? undefined,
      })
      const dlText = chip.downloadUsbPath
        ? `${board.remote ? '远端 ' : ''}${chip.downloadUsbPath}${chip.usbId ? ` (${chip.usbId})` : ''}`
        : '—'
      connItems.push({
        label: `${prefix}下载口`,
        value: dlText,
        mono: true,
      })
    }
  }

  return (
    <Sheet
      title={board.name}
      subtitle={subtitle}
      menuItems={menuItems}
      tabs={[
        { key: 'overview', label: '概览' },
        ...consoleTabs.map(item => ({ key: item.key, label: item.label })),
        ...(logsOffered ? [{ key: 'logs' as const, label: '日志' }] : []),
        { key: 'conn', label: '连接' },
      ]}
      activeTab={effectiveTab}
      onTabChange={onTabChange}
      consoleMode={Boolean(resolvedConsole) || effectiveTab === 'logs'}
      onClose={onClose}
    >
      <div className="board-sheet-content">
      <div className="board-detail-workbench">
        <aside className="board-detail-sidebar" aria-label="板子信息">
          <button type="button" className="board-detail-back" onClick={onClose}>← 板子</button>
          <div className="board-detail-hero">
            <div className={`board-detail-art ${meta.tone}`} aria-hidden="true">
              <img src={artwork.icon} alt="" />
              <span>{boardCardInitials(board, meta.glyphText)}</span>
            </div>
            <div>
              <p className="board-detail-eyebrow">{board.product ?? '开发板'} · {board.soc?.toUpperCase() ?? 'SOC 未知'}</p>
              <h3 className="board-detail-name">{board.name}</h3>
              <p className="board-detail-location">{subtitle}</p>
            </div>
          </div>

          <div className="stack-20 board-overview">
            <KvList items={overviewItems} />

            {board.waiters.length > 0 && (
              <div className="field-group">
                <span className="field-label">排队顺序</span>
                <ol className="board-queue-list">
                  {board.waiters.map((waiter, index) => {
                    const who = holderOn(board, waiter.holder, you)
                    return (
                      <li key={waiter.id} className={`board-queue-item ${who.isYou ? 'yours' : ''}`.trim()}>
                        <span className="board-queue-pos">{index + 1}</span>
                        <strong title={who.tooltip}>{who.label}</strong>
                        <span>{waiter.purpose || '等待使用'}</span>
                      </li>
                    )
                  })}
                </ol>
              </div>
            )}

            <div className="board-detail-status-card">
              <strong>{holder ? `${holder.label} 在用` : '空闲'}</strong>
              <span>{holder ? '当前操作受锁保护。' : '单步动作会自动拿锁，长期操作建议点击拿锁。'}</span>
            </div>

            <div className="sheet-actions">
              {meta.mine && (
                <Button
                  variant="primary"
                  disabled={busy || !meta.canControl}
                  onClick={() => void run(nextLabel ? `已放锁，已交给 ${nextLabel}` : '已放锁', () => api.unlock(board.name))}
                >
                  {nextLabel ? `放锁给 ${nextLabel}` : '放锁'}
                </Button>
              )}
              {!board.lease && (
                <Button variant="primary" disabled={busy || !meta.canControl} onClick={() => onPrompt({ kind: 'lock', board })}>
                  拿锁
                </Button>
              )}
              {board.lease && !meta.mine && meta.queuePosition < 0 && (
                <Button variant="primary" disabled={busy || !meta.canControl} onClick={() => onPrompt({ kind: 'queue', board })}>
                  排队
                </Button>
              )}
            </div>
          </div>
        </aside>

        <section className={`board-detail-stage board-detail-stage-${stage}`} aria-label="板子工作区">
      {effectiveTab === 'overview' && (
        <div className="board-detail-welcome">
          <div className="board-detail-welcome-mark" aria-hidden="true">⌘</div>
          <h3>板子工作区</h3>
          <p>从上方切换到串口或日志，查看这块板子的实时工作状态。</p>
        </div>
      )}

      {resolvedConsole?.view && (
        <ModuleConsoleFrame
          key={resolvedConsole.view.moduleId}
          moduleId={resolvedConsole.view.moduleId}
          entry={resolvedConsole.view.entry}
          label={resolvedConsole.label}
          board={board}
          canSend={meta.mine && meta.canControl}
          onToast={toast}
          onRefresh={refresh}
        />
      )}

      {resolvedConsole && !resolvedConsole.view && (
        <Console
          key={board.name}
          boardName={board.name}
          dies={board.chips}
          canSend={meta.mine && meta.canControl}
          onSend={(die, text) => api.send(board.name, die, text)}
          onError={message => toast(message, true)}
        />
      )}

      {effectiveTab === 'conn' && <KvList items={connItems} />}
      {effectiveTab === 'logs' && <BoardLogs key={board.name} board={board} />}
        </section>
      </div>
      </div>
    </Sheet>
  )
}
