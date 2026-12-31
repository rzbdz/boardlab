# Frontend contract

Boardd owns the data model. Frontends read board, lease, and module data through
the existing HTTP API. The wire types live in `src/shared/types.ts`. Use
`GET /api/state` for a snapshot, `GET /api/modules` for module declarations,
and `GET /api/events` for change notifications. Console history and output
use `GET /api/console`. Board operations use the existing HTTP endpoints and
remain subject to boardd's lease checks.

Each frontend owns its view model. It can derive groups, filters, statuses and
available actions from the wire data, and keep navigation and selection in
browser state. The presentation layer renders that view model and owns the
layout, CSS, and components. Both layers live in the frontend package.

An installed module can declare a complete workbench in its manifest:

```json
{
  "ui": {
    "title": "Example workbench",
    "frontend": { "version": 1, "entry": "index.html" }
  }
}
```

Put the entry and its assets in the module's `ui/` directory and use relative
asset links. The declaration version covers the host entry contract. The
frontend uses boardd's HTTP API directly, without importing the bundled UI.

Start boardd with `boards serve --frontend <module-id>` to select an enabled
module. Selection applies to that boardd instance. The root redirects to the
module entry via the existing module UI route. When the selection is omitted,
disabled or unavailable, boardd serves the bundled UI. The HTTP API and MCP
routes keep their existing meaning. Installing a module does not select it.

A browser can select a frontend at the workbench root with
`?frontend=<module-id>`. An empty value opens SimpleUI. The Settings page
reads the bundled and available module frontends from `GET /api/frontends`. The selection is
a link and applies to that navigation; it does not change the daemon
default or another user's session. A frontend module can offer the same
links in its own settings.

A selected frontend runs on the boardd origin and can call the same API as the
bundled UI. Install and select frontend code from publishers you trust.

SimpleUI is bundled under `dist/builtin/simple-ui`. Its descriptor records
the frontend entry and the release ships all browser assets alongside it.
The bundled frontend needs no module process, marketplace connection, or
first-start install.

## Modern frontend adapter

The bundled Modern frontend (`dist/builtin/modern`, selected with
`--frontend modern`) was built against the better-boardlab wire shapes. Boardd
answers those shapes through an adapter in `src/server/modern-bff.ts` and
`src/server/modern-compat.ts`. The adapter is a translation of mainline's own
data and follows the same rules as the rest of boardd:

- **Boardd is the source of truth.** State, boards, history, modules, module
  sources, the module market, updates and logs come from boardd's service and
  HTTP routes. The adapter renames fields and fills enums; it does not add
  entities, pages or capabilities.
- **Module code is the only source of module UI.** `state.modules` lists the
  modules boardd has loaded (`GET /api/modules`) plus the two view parts the
  Modern bundle carries itself (its appearance and version settings). A module
  that is not installed contributes nothing: no module entry, no state part, no
  page, no endpoint.
- **Missing capabilities are absent.** An endpoint for a capability mainline
  does not implement (for example the alerts bus, the human-requests module's
  own asks, chat, image markets or JTAG) answers `404`. It never answers an
  empty shape or a fake success, and no write is accepted without doing the
  work. Module requests (`GET /api/modules/requests` and its `answer` and
  `cancel` writes) are mainline's own routes, so the Modern page reads them
  through the same API and shows who asks (`ModuleRequest.requester`), the
  two requests that expire first and the rest behind a button; the history
  titles for `module-request-answer` and `module-request-cancel` match
  mainline's page.
- **The API index says what is served.** `GET /api` lists mainline's routes
  together with the Modern reads and writes the adapter answers, and nothing
  else. The bundled Modern page asks the index before a call an older boardd
  would answer `404` to (the notification bus, boot marks, boot records, the
  file store, the release source) and leaves that part out where it is not
  served; on a boardd that has them the same page uses them as before.
- **Writes go through mainline's own operations.** Console input uses the
  lease-checked `send`; cancel stops the run store's running run; update
  actions call mainline's update service. Everything else is either mainline's
  own route or not there.
- **The module page is the frontend's own.** Modern's module page
  (`/api/module-markets` → `views/modules.js`) is a page part of the Modern
  frontend, listed under its own id. It reads boardd's module API
  (`/api/modules`, `/api/modules/sources`, `/api/modules/market`) and presents
  installed modules, the market and its sources in the page's own element
  language. Adding a source installs nothing; installed modules are loaded by
  boardd. It does not ship page parts for modules that are not installed.
