# Update handover

This document is an instructions-only template for supervised deployments. It does not execute a checkout, fetch, build, restart, or rollback operation.

## Record metadata

Record the running build metadata, source commit or immutable release tag, target channel and metadata, and whether a restart is scheduled. Stable releases follow semantic version tags such as `v1.2.3`. Preview follows the approved `main` commit.

## Routine handover

Use deployment-specific settings from the service environment for `BOARDLAB_ROOT`, `BOARDLAB_STATE_DIR`, `BOARDLAB_BIN`, `BOARDLAB_SERVICE`, and `BOARDLAB_CHANNEL`. Before changing files or restarting the service, verify that no board lease is active, no scan is running, and the supervised service is stopped. Invoke the site's approved wrapper for `boards updates --check` and the selected upgrade operation. A busy lab must leave the candidate untouched and report that restart is waiting.

## Rollback

Choose an immutable release tag or commit. Stop new work, verify the lab is idle, stop the supervised service, and have the operator use the site's approved rollback wrapper. Confirm the checkout is clean and record the previous commit before switching. If the build fails, restore the previous checkout and build, then start the service only after repeating the idle-lab check. Confirm the Web UI and `boards updates --check` before returning the lab to users.

The template contains no hostnames, credentials, slot names, or deployment paths. It must not modify an existing service or deployment automatically.
