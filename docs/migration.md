# Updating, backup and rollback

For a boardd that runs from a git checkout under `systemd --user`, as in the README's quick start. Paths below use the default state directory, `~/.local/state/troy-boards`; `--state-dir`, `$BOARDS_STATE_DIR` and `$XDG_STATE_HOME/troy-boards` take precedence in that order.

## Check that the lab is idle

A restart interrupts consoles and boots. `boards list` shows locked boards as `使用中`, but hides boards whose control module is disabled. The complete check, the one `boards upgrade` makes, reads the database and works while boardd runs; both lists must be empty:

```sh
node -e '
const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: true })
console.log(db.prepare("SELECT board, holder FROM leases WHERE status = ?").all("held"))
console.log(db.prepare("SELECT id FROM scans WHERE status = ?").all("running"))
' ~/.local/state/troy-boards/boards.sqlite
```

## Back up

`boards export` prints the local boards as TOML (name, slot, serial, product, base MAC, and per chip the baud rate, serial alias and device, download USB path, USB ID). It has no slots, modules, settings, locks or history, and nothing reads it back.

A restorable backup is a copy of the whole state directory made while boardd is stopped. It holds `boards.sqlite` (everything above plus module configuration, credentials and source tokens) with its WAL file `boards.sqlite-wal` when present, installed modules (`modules/installed/`; `boards module link` installs are only symlinks), module data (`module-data/`) and the CLI's lock tokens.

```sh
systemctl --user stop boardd.service
cp -a ~/.local/state/troy-boards ~/boardlab-state-$(date +%F)
```

## Update with `boards upgrade`

Both commands need a running boardd:

```sh
boards updates --check            # refresh module sources, ask origin for the latest release
boards upgrade [--channel stable|preview]
```

`stable` (the default) follows `vX.Y.Z` tags on the checkout's `origin`, `preview` follows `origin/main`; `--channel` also saves the choice. `boards updates` reports `update-available`, `up-to-date`, `ahead`, `undeployed` (the checkout's `HEAD` is not what `dist/` was built from; upgrading builds it without fetching), `no-tags` (stable cannot upgrade) or `error` (with git's message).

`boards upgrade` refuses when a board is locked, a scan or another upgrade is running, or `git status --porcelain` prints anything. Otherwise it checks out the latest tag (`git checkout --detach`) or fast-forwards `main`, runs `pnpm install --frozen-lockfile` (then `pnpm install` if that fails) and `pnpm run build`. If the lab became busy meanwhile, the build waits for a manual restart. Under systemd boardd then ends itself with `SIGTERM` and exits with status 0, so the unit needs `Restart=always` to come back. A unit with `Restart=on-failure` stays down until `systemctl --user start boardd.service`. If a step fails, the old build keeps running and the checkout stays where the step left it.

Modules are not upgraded: `boards updates` lists newer versions, and `boards module install <id> --source <source> [--version <v>]` installs one, keeping its configuration.

## Update or roll back by hand

```sh
systemctl --user stop boardd.service             # after the idle check
cp -a ~/.local/state/troy-boards ~/boardlab-state-$(date +%F)
cd /path/to/boardlab
git status --porcelain                           # must print nothing
git fetch --tags origin
git checkout --detach v1.2.3
pnpm install --frozen-lockfile
pnpm run build
systemctl --user start boardd.service
boards updates                                   # "当前" shows v1.2.3
```

boardd migrates the database forward on start and never back; an older build exits with `数据库版本高于当前程序，请使用匹配版本。`. Before rolling back, compare the target's schema with the database's:

```sh
git show v1.2.3:src/server/db.ts | grep 'const SCHEMA_VERSION'
node -e 'console.log(new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: true }).prepare("PRAGMA user_version").get())' ~/.local/state/troy-boards/boards.sqlite
```

If the target's is lower, also restore the state copy made before the update that raised it. `journalctl --user -u boardd.service` shows why boardd did not start.

## Module registries

Add a source on the Modules page. Its URL (`http`, `https` or `file`) points at a `registry.json`; a token is sent as the `PRIVATE-TOKEN` header. When the built-in `official` source is unreachable, boardd uses `dist/registry.json` and `dist/packages/` of the hub checkout in `BOARDS_MODULES_DIR`.

```json
{
  "schemaVersion": 1,
  "modules": [{
    "id": "example-tools", "name": "Example tools", "category": "tools", "contracts": ["lab.target@1"],
    "versions": [{ "version": "1.0.0", "downloadUrl": "https://example.invalid/example-tools-1.0.0.tgz", "sha256": "<hex>" }]
  }]
}
```

Each module needs `id`, `name`, `category` and at least one version; the highest is installed unless `--version` says otherwise. boardd checks the download's SHA-256 when `sha256` is given, then needs `manifest.json` at the archive root or in its single top-level directory, with the module's `id`. It records the registry's `version`, so keep it equal to the manifest's. In a `boardlab-hub` checkout, `node scripts/build-registry.mjs --out dist --base-url <packages URL>` builds the packages and an index of the current version of each module.
