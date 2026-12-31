/**
 * Type test, checked by `pnpm run typecheck` and not run on its own: a frontend written against `boardlab/ui` that
 * overrides every part of the boards page and the shell's parts, and lays the boards page and the board sheet out
 * anew with their hooks. `ui-overrides-boards.spec.ts` mounts some of it.
 */
import { useState } from 'react'
import {
  BoardCard as PageBoardCard,
  BoardConnections,
  BoardConsolePane,
  BoardLockActions,
  BoardLogs,
  BoardPromptDialog,
  BoardQueue,
  BoardSheetFrame,
  BoardStatusList,
  Button,
  builtin,
  defineFrontend,
  Dialog,
  KvList,
  matchesBoardFilter,
  ModuleRequestItem,
  SlotGlyph,
  StatusDot,
  TopBar,
  useBoardFlash,
  useBoardLogs,
  useBoardPrompt,
  useBoardSheet,
  useBoardsPage,
  useIdentityForm,
  useModuleRequests,
  useModuleTabFrame,
  useShell,
  type BoardCardActionsProps,
  type BoardCardProps,
  type BoardConnectionsProps,
  type BoardConsolePaneProps,
  type BoardEmptySlotRowProps,
  type BoardFilter,
  type BoardFlashDialogProps,
  type BoardFlashOutputProps,
  type BoardFlashStatusProps,
  type BoardGroupHeadingProps,
  type BoardHostGroupProps,
  type BoardLockActionsProps,
  type BoardLogLinesProps,
  type BoardLogMessageProps,
  type BoardLogNoticeProps,
  type BoardLogsProps,
  type BoardLogSearchProps,
  type BoardLogToolbarProps,
  type BoardMoreMenuProps,
  type BoardOverviewProps,
  type BoardPromptDialogProps,
  type BoardQueueProps,
  type BoardSheetFrameProps,
  type BoardSheetProps,
  type BoardsHeaderProps,
  type BoardsNoBoardsProps,
  type BoardsNoSlotsProps,
  type BoardStatusListProps,
  type BoardsTabsProps,
  type IdentityDialogProps,
  type ModuleRequestItemProps,
  type ModuleTabHeaderProps,
  type ModuleTabPageProps,
  type RequestAskerProps,
  type RequestPromptProps,
  type SidebarNavItemProps,
  type TopBarStatusProps,
  type TopBarThemeSwitchProps,
  type TopBarUserMenuProps,
} from 'boardlab/ui'

// The example of docs/frontend.md, as written there.

function BoardCard({ board, meta, onOpen }: BoardCardProps) {
  return (
    <article className="my-card" onClick={() => onOpen()}>
      <h3>{board.name}</h3>
      <StatusDot tone={meta.tone} label={meta.stateLabel} />
      <Button onClick={event => { event.stopPropagation(); onOpen('console') }}>打开</Button>
    </article>
  )
}

function MyBanner() {
  return <p className="my-banner">示例</p>
}

const DefaultTopBar = builtin(TopBar)

export const docsExample = defineFrontend({
  components: {
    BoardCard,
    TopBar: props => <><DefaultTopBar {...props} /><MyBanner /></>,
  },
})

// One override of each part.

export const everyPart = defineFrontend({
  components: {
    BoardsHeader: ({ summary, proposals, onOpenProposals }: BoardsHeaderProps) => (
      <header><h1>板子</h1>{summary}<button onClick={onOpenProposals}>{proposals}</button></header>
    ),
    BoardsTabs: ({ tabs, value, onChange }: BoardsTabsProps) => (
      <nav>{tabs.map(tab => <button key={tab.key} aria-pressed={tab.key === value} onClick={() => onChange(tab.key)}>{tab.label} {tab.count}</button>)}</nav>
    ),
    BoardHostGroup: ({ group, headingId, children }: BoardHostGroupProps) => (
      <section aria-labelledby={headingId}><h2 id={headingId}>{group.label}</h2>{children}</section>
    ),
    BoardGroupHeading: ({ group, id }: BoardGroupHeadingProps) => <h2 id={id}>{group.label} · {group.boards.length}</h2>,
    BoardCardActions: ({ board, action, menu }: BoardCardActionsProps) => (
      <div>
        <button disabled={action.disabled} title={action.title} onClick={action.run}>{action.label}</button>
        <span>{board.name}: {menu.length}</span>
      </div>
    ),
    BoardMoreMenu: ({ board, items }: BoardMoreMenuProps) => (
      <select aria-label={board.name}>{items.map((item, index) => <option key={index}>{item.kind === 'separator' ? '—' : item.label}</option>)}</select>
    ),
    BoardsNoSlots: ({ onOpenModules }: BoardsNoSlotsProps) => <button onClick={onOpenModules}>去配置</button>,
    BoardsNoBoards: ({ view, onOpenScan, onOpenModules }: BoardsNoBoardsProps) => (
      <button onClick={view === 'local' ? onOpenScan : onOpenModules}>{view}</button>
    ),
    BoardEmptySlotRow: ({ slot, hint, onOpenScan }: BoardEmptySlotRowProps) => <li onClick={onOpenScan}>{slot.slot} {hint}</li>,
    BoardSheetFrame: ({ board, subtitle, tabs, tab, onTabChange, onClose, children }: BoardSheetFrameProps) => (
      <aside aria-label={board.name}>
        <p>{subtitle}</p>
        {tabs.map(item => <button key={item.key} aria-pressed={item.key === tab} onClick={() => onTabChange(item.key)}>{item.label}</button>)}
        <button onClick={onClose}>关闭</button>
        {children}
      </aside>
    ),
    BoardOverview: ({ board, status, queue, actions }: BoardOverviewProps) => (
      <div>
        <BoardStatusList board={board} items={status} />
        <BoardQueue board={board} entries={queue} />
        <BoardLockActions board={board} actions={actions} />
      </div>
    ),
    BoardStatusList: ({ items }: BoardStatusListProps) => <KvList items={items} />,
    BoardQueue: ({ entries }: BoardQueueProps) => (
      <ol>{entries.length ? entries.map(entry => <li key={entry.waiter.id}>{entry.position} {entry.who.label} {entry.purpose}</li>) : <li>没有人排队</li>}</ol>
    ),
    BoardLockActions: ({ actions }: BoardLockActionsProps) => (
      <div>{actions.map(action => <button key={action.kind} disabled={action.disabled} onClick={action.run}>{action.label}</button>)}</div>
    ),
    BoardConsolePane: (props: BoardConsolePaneProps) => <div className="my-console"><BuiltinConsolePane {...props} /></div>,
    BoardConnections: ({ board, items }: BoardConnectionsProps) => <div title={board.name}><KvList items={items} /></div>,
    BoardLogToolbar: ({ dies, die, onDie, loading, onRefresh }: BoardLogToolbarProps) => (
      <div>{dies.map(item => <button key={item} aria-pressed={item === die} onClick={() => onDie(item)}>{item}</button>)}<button disabled={loading} onClick={onRefresh}>刷新</button></div>
    ),
    BoardLogSearch: ({ query, onQuery }: BoardLogSearchProps) => <input value={query} onChange={event => onQuery(event.target.value)} />,
    BoardLogNotice: ({ text }: BoardLogNoticeProps) => <strong>{text}</strong>,
    BoardLogMessage: ({ status }: BoardLogMessageProps) => <p>{status.kind === 'error' ? status.error : status.kind}</p>,
    BoardLogLines: ({ lines }: BoardLogLinesProps) => <ol>{lines.map(line => <li key={line.number} value={line.number}>{line.line}</li>)}</ol>,
    BoardFlashStatus: ({ present, label, running, onCheck }: BoardFlashStatusProps) => (
      <p>{present === null ? '…' : label}<button disabled={running} onClick={onCheck}>检测</button></p>
    ),
    BoardFlashOutput: ({ output }: BoardFlashOutputProps) => <pre>{output}</pre>,
    TopBarStatus: ({ connected }: TopBarStatusProps) => <span>{connected ? '在线' : '离线'}</span>,
    TopBarThemeSwitch: ({ resolvedTheme, onThemePref }: TopBarThemeSwitchProps) => (
      <button onClick={() => onThemePref(resolvedTheme === 'dark' ? 'light' : 'dark')}>{resolvedTheme}</button>
    ),
    TopBarUserMenu: ({ you, onOpenIdentity }: TopBarUserMenuProps) => <button onClick={onOpenIdentity}>{you}</button>,
    SidebarBrand: () => <div>我的实验室</div>,
    SidebarNavItem: ({ item, active, onSelect }: SidebarNavItemProps) => (
      <button aria-current={active ? 'page' : undefined} onClick={onSelect}>{item.icon}{item.label}{item.badge ?? ''}</button>
    ),
    ModuleTabHeader: ({ label, subtitle }: ModuleTabHeaderProps) => <h1 title={subtitle}>{label}</h1>,
    ModuleRequestItem: (props: ModuleRequestItemProps) => <div className="my-request"><BuiltinRequestItem {...props} /></div>,
    RequestAsker: ({ request, moduleName, you }: RequestAskerProps) => <p>{request.requester ?? moduleName} → {you}</p>,
    RequestPrompt: ({ text }: RequestPromptProps) => <blockquote>{text}</blockquote>,
  },
})

const BuiltinConsolePane = builtin(BoardConsolePane)
const BuiltinRequestItem = builtin(ModuleRequestItem)

// Pages, sheets and dialogs laid out anew with their hooks and the parts.

/** A boards page with filters and three layouts, built from `useBoardsPage` and the built-in parts. */
export function ModernBoardsPage() {
  const page = useBoardsPage()
  const [filter, setFilter] = useState<BoardFilter>('all')
  const [layout, setLayout] = useState<'cards' | 'hosts' | 'list'>('cards')
  const cards = page.boards.map(page.card).filter(card => matchesBoardFilter(card.meta, filter))
  return (
    <div className="modern">
      <h1>板子 <small>{page.summary}</small></h1>
      {(['all', 'free', 'mine', 'attention'] as const).map(key => <button key={key} onClick={() => setFilter(key)}>{key}</button>)}
      {(['cards', 'hosts', 'list'] as const).map(key => <button key={key} onClick={() => setLayout(key)}>{key}</button>)}
      {layout === 'cards' && <div className="modern-grid">{cards.map(card => <PageBoardCard key={card.board.name} {...card} />)}</div>}
      {layout === 'hosts' && page.groups.map(group => (
        <section key={group.key}>
          <h2>{group.label}</h2>
          {group.boards.map(page.card).filter(card => matchesBoardFilter(card.meta, filter)).map(card => <PageBoardCard key={card.board.name} {...card} />)}
        </section>
      ))}
      {layout === 'list' && (
        <table>
          <tbody>
            {cards.map(card => (
              <tr key={card.board.name} onClick={() => card.onOpen()}>
                <td><SlotGlyph label={card.meta.glyphText} tone={card.meta.tone} /></td>
                <td>{card.board.name}</td>
                <td>{card.meta.stateLabel}</td>
                <td><button disabled={card.action.disabled} onClick={event => { event.stopPropagation(); card.action.run() }}>{card.action.label}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {page.sheet && (
        <ModernBoardSheet board={page.sheet.board} tab={page.sheet.tab} onTabChange={page.setSheetTab} onClose={page.closeSheet} onPrompt={page.openPrompt} />
      )}
      {page.prompt && <BoardPromptDialog prompt={page.prompt} onClose={page.closePrompt} />}
    </div>
  )
}

/** A board sheet with the console, the log or the ports, and a side column of facts, queue and lock buttons. */
export function ModernBoardSheet({ board, tab, onTabChange, onClose, onPrompt }: BoardSheetProps) {
  const sheet = useBoardSheet({ board, tab: tab === 'overview' ? 'console' : tab, onTabChange, onPrompt })
  return (
    <BoardSheetFrame
      board={board}
      subtitle={sheet.subtitle}
      menu={sheet.menu}
      tabs={sheet.tabs.filter(item => item.key !== 'overview')}
      tab={sheet.tab === 'overview' ? 'conn' : sheet.tab}
      onTabChange={onTabChange}
      consoleMode={sheet.consoleMode}
      onClose={onClose}
    >
      <div className="modern-sheet">
        <div className="modern-main">
          {sheet.console
            ? <BoardConsolePane board={board} console={sheet.console} canSend={sheet.canSend} />
            : sheet.tab === 'logs' ? <BoardLogs key={board.name} board={board} /> : <BoardConnections board={board} items={sheet.connections} />}
        </div>
        <aside className="modern-side">
          <BoardStatusList board={board} items={sheet.status} />
          <BoardQueue board={board} entries={sheet.queue} />
          <BoardLockActions board={board} actions={sheet.actions} />
        </aside>
      </div>
    </BoardSheetFrame>
  )
}

function PlainLogs({ board }: BoardLogsProps) {
  const logs = useBoardLogs(board)
  return <pre title={board.name}>{logs.status ? logs.status.kind : logs.lines.map(line => line.line).join('\n')}</pre>
}

function PlainPrompt({ prompt, onClose }: BoardPromptDialogProps) {
  const form = useBoardPrompt(prompt, onClose)
  return (
    <Dialog title={form.copy.title} onClose={onClose} actions={<button disabled={!form.canSubmit} onClick={() => void form.submit()}>{form.copy.confirmText}</button>}>
      <input value={form.text} onChange={event => form.setText(event.target.value)} />
    </Dialog>
  )
}

function PlainFlash({ board, onClose }: BoardFlashDialogProps) {
  const flash = useBoardFlash(board)
  return (
    <Dialog title={board.name} onClose={onClose} actions={<button disabled={!flash.canSubmit} onClick={() => void flash.submit()}>{flash.submitLabel}</button>}>
      <input type="file" onChange={event => flash.setFile(event.target.files?.[0] ?? null)} />
    </Dialog>
  )
}

function PlainRequests() {
  const requests = useModuleRequests()
  return (
    <div id={requests.listId}>
      {requests.shown.map(request => <ModuleRequestItem key={request.id} {...requests.item(request)} />)}
      {requests.hidden > 0 && <button onClick={requests.toggleExpanded}>{requests.expanded ? '收起' : requests.hidden}</button>}
    </div>
  )
}

function FullModuleTab({ moduleId, entry, label, theme, user, onToast, onRefresh }: ModuleTabPageProps) {
  const { ready, frame } = useModuleTabFrame({ moduleId, entry, theme, user, onToast, onRefresh })
  return <iframe ref={frame.ref} src={frame.src} onLoad={frame.onLoad} title={label} hidden={!ready} />
}

function PlainIdentity({ onClose, onSaved }: IdentityDialogProps) {
  const form = useIdentityForm(onClose, onSaved)
  const { you } = useShell()
  return (
    <Dialog title={you} onClose={onClose} actions={<button disabled={!form.valid} onClick={form.submit}>保存</button>}>
      <input value={form.text} onChange={event => form.setText(event.target.value)} />
    </Dialog>
  )
}

export const wholePages = defineFrontend({
  components: {
    BoardsPage: ModernBoardsPage,
    BoardSheet: ModernBoardSheet,
    BoardLogs: PlainLogs,
    BoardPromptDialog: PlainPrompt,
    BoardFlashDialog: PlainFlash,
    ModuleRequestBanner: PlainRequests,
    ModuleTabPage: FullModuleTab,
    IdentityDialog: PlainIdentity,
  },
})
