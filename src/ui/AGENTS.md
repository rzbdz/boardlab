# Web UI (`src/ui/`)

The web page boardd serves: React 18, bundled by `scripts/build.mjs` into `dist/builtin/simple-ui/ui/`. It talks to boardd only through `api.ts` and the server-sent event streams, and it never handles lease tokens. A version 2 frontend module overrides any of its components by name ([docs/frontend.md](../../docs/frontend.md)).

## Layers

```
main.tsx            loads the selected frontend (frontend/loadFrontend.ts), then mounts <App/>; nothing else
app/                the shell: App (state, live events, routing, theme, identity, toasts, confirm), navigation.tsx
                    (sections and module tabs), Shell (the overridable frame: sidebar, top bar, connection banner,
                    main area), the frame for module-contributed sidebar tabs (ModuleTabPage, useModuleTabFrame) and
                    the module request banner (useModuleRequests)
components/         shared, feature-agnostic building blocks
features/<name>/    one folder per section: boards, history, scan, modules, settings, debug (preview only)
frontend/           overrides: overridable.tsx (the mechanism), components.ts (every overridable component),
                    sdk.ts (the public module `boardlab/ui`), define.ts and props.ts (its types), loadFrontend.ts
                    (selection and loading before the first render), active.ts (the frontend in use, leaving it)
api.ts              the only place that calls boardd
styles/             tokens.css, base.css, components.css, overlays.css, one file per feature (split by component past the size limit)
```

Allowed imports, and only these:

- `app/` may import `components/`, each feature's `index.ts`, and `api.ts`.
- `features/<x>/` may import `components/`, `api.ts`, `app/context.ts` (the read-only context the shell provides: live state, current user, `run`, `toast`, `confirm`, `navigate`) and its own files. A feature never imports another feature.
- `components/` imports nothing from `app/` or `features/`; components get their data through props.
- `frontend/overridable.tsx` imports only React, and every layer may import it. `app/` may also import `frontend/active.ts`.
- `frontend/components.ts` and `frontend/sdk.ts` may import anything public in `src/ui`; nothing in `src/ui` imports them, so they create no cycles. `frontend/loadFrontend.ts` imports `api.ts`, `active.ts`, `define.ts` and `overridable.tsx` only.
- `src/ui` imports types from `src/shared/types.ts` only, never from `src/server/`. `components/format.ts` alone imports `src/shared/holder.ts`; features show holders through `displayHolder` (and `holderOn` for one board's lease and queue).

What the shell may know: the list of sections, taken from each feature's `index.ts` (`id`, `label`, `icon`, `order`, an optional `badge`, `previewOnly`), and the sidebar tabs modules contribute through `manifest.ui.navTabs`, which it renders in `ModuleTabPage`. The shell never knows what is inside a feature.

## Overridable components

Every component is created with `overridable` under its export name, which is unique across the page, and is exported from `frontend/components.ts` (and so from `boardlab/ui`):

```tsx
export const Panel = overridable('Panel', function Panel({ padded = false, children }: PanelProps) { … })
```

- A new component is wrapped and exported in the same change; `tests/ui-overridable-coverage.spec.ts` fails otherwise. The test keeps the list of exceptions: `App` (the host) and the boundary inside `overridable.tsx`.
- Its props are part of version 2 of the contract: add optional fields only. Add a `<Name>Props` alias to `frontend/props.ts` for a component without a props type of its own.
- Split a large component into smaller overridable ones rather than giving it switches: an override of the small part survives later changes of the rest. Keep the logic a module would otherwise copy in pure functions next to the feature and export them from `sdk.ts`.
- `Shell` gets everything through props (`ShellProps`) and renders the frame; it sits outside `ShellContext`, so it never calls `useShell`. Pages are looked up in `app/navigation.tsx` through their overridable components.
- Never compare a component by identity (`element.type === Row`): with an override it is another function.

## Shared components

Panel, GroupedList and Row, SlotGlyph, StatusDot (dot and words), Button (primary, secondary, plain, danger), IconButton, Menu (the `⋯` and filter pull-downs; no native `<select>` for filters; items `MenuOption`, `MenuSectionLabel`), Sheet (right inset, with a segmented control; `SheetHeader`), Dialog (centred, for prompts and pickers; `DialogHeader`), Segmented, Switch, SearchField, Field, Disclosure (`DisclosureSummary`), Console (`useConsoleStream`: stream, follow-scroll, input gated by the lock; parts `ConsoleBar`, `ConsoleDieSwitcher`, `ConsoleOutput`, `ConsoleInput`), EmptyState, Toasts (`Toast`), Avatar and the icons. A component with parts keeps focus, Escape and keys in the host, so an override of a part cannot break them; the props' comments say what an override must keep.

Anything two features use lives in `components/` and is exported from `components/index.ts`. A feature folder holds only what is specific to it.

Overlays (menus, dialogs, sheets) handle Escape only through `useEscape`, which gives each key press to the overlay opened last, and a modal one takes and gives back the focus with `useReturnFocus`; never add another Escape listener or move the focus by hand when one closes.

## Features

- `boards`: tabs for local slots, peer-shared remote nodes, and empty slots (only when there are any); board cards grouped by host, whose button opens the console when it can be opened or a console module can say why not, and otherwise releases your lock (`boardConsoleAction`); the board sheet with 概览 (holder, purpose, queue, actions), the console (one tab per enabled module with a `consoleView`, or the built-in one), 日志 (the recent serial log of each readable chip, with search and 刷新; only offered when a chip can be read), and 连接 (ports per die); prompts for 拿锁, 排队, 抢锁 and flashing.
  Logic lives in hooks beside the parts: `useBoardsPage` (tabs, groups, `card(board)` giving `BoardCardProps`, sheet and prompt), `useBoardSheet`, `useBoardLogs`, `useBoardPrompt`, `useBoardFlash`; pure derivations in `boardsView.ts`, `boardActions.ts`, `boardSheetModel.ts`. The page, sheet and log tab only lay out parts (`BoardsHeader`, `BoardsTabs`, `BoardHostGroup`, `BoardCard`, `BoardCardActions`, `BoardOverview`, `BoardConsolePane`, …).
- `history`: one entry per use of a board (a lease from take to release, with the actions under it), plus entries for configuration, scans and modules; grouped by day, newest first; two lines until expanded; one search field and a 筛选 menu. `useHistoryPage()` holds the loading, filters and expanded entries; the page lays out `HistoryHeader`, `HistoryToolbar`, `HistoryActiveFilters`, `HistoryDay` (rows `HistoryEntryRow`), the states in `HistoryStates.tsx` and `HistoryLoadMore`.
- `scan`: slot selection, 开始扫描 / 取消扫描 with the reason it is blocked, live steps and result, proposals with 忽略 / 登记, raw evidence behind a disclosure. `useScanPage()`, `useProposals()` and `useScanEvidence()` hold the logic and `scanText.ts` the texts; the parts are `ScanHeader`, `ScanSlotSection` (`ScanSlotRow`, `ScanSlotsEmpty`), `ScanAction`, `ProposalSection` (`ProposalRow`, `ProposalBatchActions`) and `ScanResultSection` (`ScanRunningSection`, `ScanFinishedSection`, `ScanResultRow`, `ScanResultChips`, `ScanEvidence`, `ScanResultEmpty`).
- `modules`: 已安装 / 模块市场 / 来源; module sheet with the settings form generated from the manifest (redacting `password` fields via `secretsSet`), files (replace, restore), actions, manual slot editor for `lab.power@1` modules without `discover`, details and uninstall; local install dialog. The page, the lists, the sheet, its sections and the dialogs are layout over hooks in `use*.ts` (`useModulesPage`, `useModuleSheet`, …); cards, rows, fields, sections and empty states are parts of their own (`ModuleCard`, `MarketRow`, `SourceRow`, `ModuleField`, `ModuleConfigSection`, …).
- `settings`: the workbench frontends to switch to (only when a module offers one), BoardLab version and update channel, running and source build, update and deploy; module sync schedule. `SettingsPage` only places the sections (`FrontendSection`, `BoardlabUpdateSection`, `ModuleSyncSection`), each fed by its hook (`useFrontends`, `useBoardlabUpdate`, `useModuleSync`), so an override can reorder, drop or add sections.
- `debug`: preview-only tools for driving the fake bench (`DebugSummary`, `DebugSection`). It must never appear outside `pnpm run preview`.

A feature's `index.ts` exports only its section descriptor and its page component.

## Visual language

The reference is the static prototype "M3", light and dark. Keep the page calm and low-density.

- Skeleton: a flush sidebar (224 px, white, dark `#12161E`, hairline border); a slim top bar (56 px) with the boardd connection state, the light/dark switch and the user; Inter; accent `#0F62FE` (dark `#4C8DFF`).
- Canvas `#EEF1F5` (dark `#0D1015`); page content is at most 1240 px wide and centred. Content sits in white panels (dark `#161B23`) with a hairline border and radius 16; light adds one shared soft shadow, dark has none.
- Boards and installed modules are cards in a grid with as many columns as fit, each at least 300 px wide, one column on narrow screens. A card lifts by 2 px on hover with a stronger border and a deeper shadow; rows and panels only change their background or border.
- Other lists are grouped rows inside one panel. A board card starts with a rounded square showing the slot number (green free, grey held by someone else, accent yours, red a problem), then the name and one secondary line, then the state as a dot and a few words, one button and a `⋯` menu.
- No stat cards, no badges on badges, no boxes inside boxes. A list item shows at most two lines. Technical details (ids, contracts, process ids, paths) sit behind a disclosure.
- Every colour, radius, shadow, font size and spacing comes from `styles/tokens.css`. No hard-coded values and no ad-hoc inline styles. Type scale: 12 / 13 / 14 / 16 / 22 / 28.

## Copy

Plain user words. Chinese punctuation in Chinese text (`，` not `,`). The viewer is 你. Latin names get a space on each side inside Chinese text. An action keeps its name in its toast (按「部署」 → 「已部署 …」). Errors say what happened and what to do next.

## Module views

Module pages (`navTabs`, `consoleView`) are served from `/api/modules/<id>/ui/` and shown in iframes. The host passes the board, the theme and callbacks through the URL and `postMessage`; a module view never receives lease tokens. An Escape pressed in a console view that no handler in the view cancelled is passed on to the host page, so it closes the open menu, dialog or board sheet as it would outside the frame; a view that uses Escape itself (a terminal sending it to the board) calls `preventDefault()` on it. Keep the host side generic: no module id may be special-cased in `app/` or a feature.

## Size limits

No `.ts` / `.tsx` file over 400 lines; `styles/*.css` files over 500 lines are split by component.

## Checking a change

`pnpm run preview` builds the page and starts boardd's HTTP server on a port of your choice, with a temporary state directory and the fake bench from the tests (fake power modules, console backend, USB and fastboot), seeded with boards, leases, history, a scan with a proposal and a local module source. It never reaches real hardware or the network. Check every visible change there, in light and dark, and look at the result in a browser rather than trusting the code.
