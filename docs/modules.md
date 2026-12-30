# Module host context

BoardLab shows a module's sidebar page (`manifest.ui.navTabs`) in an iframe and posts it a
`boardlab:module-context` message:

```json
{ "type": "boardlab:module-context", "theme": "dark", "user": "user:troy", "basePath": "/lab" }
```

- `theme` is the resolved theme of the page, `light` or `dark`.
- `user` is the person viewing the page as boardd sees them (`state.you` from `GET /api/state`): a holder
  `user:<name>`, with the name the browser chose, or boardd's own OS user when it chose none.
- `basePath` is the deployment path without a trailing slash: an empty string when BoardLab is served at `/`,
  `/lab` when it is served below `/lab/`.

Lease objects and tokens are never included.

The host sends the message each time the frame finishes loading and again whenever the theme or the user changes.
It is posted with the host's own origin as the target, so a page should ignore messages whose `event.origin` is not
its own origin (`window.location.origin`). The older `boardlab:theme` message (`{ "type": "boardlab:theme",
"theme": … }`) is still sent alongside it. A page sends `boardlab:refresh` to the host when the host should reload its
state.

Board console views (`consoleView`) receive a different message, `boardlab:console-context`, with the board, its
dies and whether the viewer may type.
