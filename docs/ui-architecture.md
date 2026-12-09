# Web UI architecture

The web page boardd serves (`src/ui`). It talks to boardd only through `src/ui/api.ts` and the server-sent
event streams; it never handles lease tokens.

## Visual language

The design was chosen from a set of previews; the reference is the static prototype "M3"
(light and dark themes):

- Skeleton: a flush white sidebar (240px, hairline border) with the sections; a slim top status bar with the
  boardd connection state, the light/dark switch and the user; Inter; accent `#0F62FE`.
- Canvas `#F3F5F8` (dark `#0E1116`); content sits in soft white panels (radius 16, one shared soft shadow,
  dark theme uses a hairline instead of a shadow).
- Lists are grouped rows inside one panel. A board row starts with a coloured rounded square showing the
  slot number (green free, grey held by someone else, accent yours, red a problem); then the name and one
  secondary line; on the right the state as a dot and a few words, one button and a `⋯` menu.
- A board's detail opens in a right inset sheet with a segmented control 概览 / 控制台 / 连接.
- Density limits: no stat cards, no badges on badges, no boxes inside boxes; a list item shows at most two
  lines; technical details (ids, contracts, process ids, paths) sit behind a disclosure.
- Copy: plain user words, Chinese punctuation in Chinese text (，not ,), the viewer is 你, Latin names get a
  space on each side inside Chinese text, an action keeps its name in its toast.

All colours, radii, shadows, font sizes and spacing come from tokens in `styles/tokens.css`; nothing else
hard-codes them. Type scale: 12 / 13 / 14 / 16 / 22 / 28.

## Layers and dependencies

```
main.tsx            mounts <App/>, nothing else
app/                shell: layout, sidebar, top bar, routing, theme, identity, toasts, live state
components/         shared, feature-agnostic building blocks
features/<name>/    one folder per section: boards, history, scan, modules
api.ts              the only place that calls boardd
styles/             tokens.css, base.css, components.css, one file per feature
```

Allowed imports, and only these:

- `app/` may import `components/`, `features/*/index.ts` (each feature's single entry), `api.ts`.
- `features/<x>/` may import `components/`, `api.ts`, `app/context.ts` (the read-only context the shell
  provides: live state, current user, `run`, `toast`, `confirm`, `navigate`), and its own files.
  A feature never imports another feature.
- `components/` imports nothing from `app/` or `features/`; components get data through props.
- `src/ui` imports types from `src/shared/types.ts` only; never from `src/server`.

What the shell may know: the list of sections (from each feature's `index.ts`: id, label, icon, order,
and an optional badge function), plus nav entries that modules contribute (`manifest.ui.navTabs`), routed to
the feature that renders them. The shell does not know what is inside a feature.

## Shared components (`components/`)

Panel, GroupedList and Row, SlotGlyph, StatusDot (dot + words), Button (primary / secondary / plain / danger),
IconButton, Menu (the `⋯` and filter pull-downs; no native `<select>` for filters), Sheet (right inset, with a
segmented control), Dialog (centred, for prompts and pickers), Segmented (tabs inside a page), Switch,
SearchField, Field (label + input), Disclosure, Console (the serial console view: stream, follow-scroll,
input gated by the lock), EmptyState, Toasts, Avatar, icons.

Any UI used by two features lives here. A feature folder holds only what is specific to it.

## Features

- `boards`: segmented tabs as today: 本地槽位, one tab per remote lab, 空槽位 (only when there are empty slots);
  the grouped list; the board sheet (概览: holder, purpose, queue, actions; 控制台; 连接: ports per die);
  prompts for 拿锁 / 排队 / 抢锁; 放锁, 复位, 进入 fastboot, 退出排队.
- `history`: one entry per use of a board (a lease from take to release, with the actions that happened under
  it), plus standalone entries for configuration, scans and modules; grouped by day, newest first; two lines
  until expanded; one search field and a 筛选 menu (only failures; per board; per person).
- `scan`: proposals with names, 忽略 / 登记 (and all-at-once); slot selection; 开始扫描 / 取消扫描 with the
  blocked reason; the live steps and result; raw evidence behind a disclosure.
- `modules`: segmented 已安装 / 模块市场 / 来源; installed list with switches, update and reload; module detail
  in the sheet (settings form from the manifest, files with replace and restore, actions, custom script
  slots for the custom-slots module, details disclosure, uninstall); market across sources with a source
  picker when a module is offered by several; sources with add / edit / sync / remove, token and
  skip-TLS options; 本地安装 dialog (path, link or copy, inspect preview, install).

## Size limits

No file over 400 lines; `styles/*.css` files over 500 lines are split by component. A feature's
`index.ts` exports only its section descriptor and its page component.

## Preview without hardware

`pnpm run preview` builds the page and starts boardd's HTTP server on a port of your choice with a temporary
state directory and the fake bench used by the tests (fake Home Assistant, serial-mux, USB and fastboot),
seeded with a few boards, leases, history, a scan with a proposal and a local module source. It never reaches
real hardware or the network. Use it for every live check of the UI.
