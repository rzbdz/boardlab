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
