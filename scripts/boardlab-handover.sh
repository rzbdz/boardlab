#!/usr/bin/env bash
# Generic supervised handover wrapper. Copy this template into a service account's
# deployment directory and set the environment variables in its service unit.
set -euo pipefail

: "${BOARDLAB_ROOT:?set BOARDLAB_ROOT to the BoardLab checkout}"
BOARDLAB_BIN="${BOARDLAB_BIN:-$BOARDLAB_ROOT/dist/cli.js}"
BOARDLAB_STATE_DIR="${BOARDLAB_STATE_DIR:-$BOARDLAB_ROOT/state}"
BOARDLAB_SERVICE="${BOARDLAB_SERVICE:-boardlab.service}"
BOARDLAB_CHANNEL="${BOARDLAB_CHANNEL:-preview}"

boards() {
  BOARDS_STATE_DIR="$BOARDLAB_STATE_DIR" node "$BOARDLAB_BIN" "$@"
}

case "${1:-check}" in
  check)
    boards updates --check
    ;;
  upgrade)
    # The daemon checks active leases and scans before scheduling its restart.
    boards upgrade --channel "${2:-$BOARDLAB_CHANNEL}"
    ;;
  rollback)
    : "${BOARDLAB_ROLLBACK_REF:?set BOARDLAB_ROLLBACK_REF to an immutable tag or commit}"
    echo "Rollback requires an operator-confirmed idle lab. Verify no board locks or scans, then stop $BOARDLAB_SERVICE."
    git -C "$BOARDLAB_ROOT" status --porcelain
    git -C "$BOARDLAB_ROOT" fetch --tags --no-prune
    git -C "$BOARDLAB_ROOT" checkout --detach "$BOARDLAB_ROLLBACK_REF"
    (cd "$BOARDLAB_ROOT" && pnpm install --frozen-lockfile && pnpm run build)
    echo "Built $BOARDLAB_ROLLBACK_REF. Start $BOARDLAB_SERVICE after the idle-lab check."
    ;;
  *)
    echo "usage: $0 check|upgrade [stable|preview]|rollback" >&2
    exit 2
    ;;
esac
