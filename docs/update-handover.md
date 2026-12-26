# Update handover

BoardLab has two release channels. The stable channel follows semantic version tags such as `v1.2.3`. The preview channel follows `origin/main`. The update response includes the running build metadata, source commit or tag, target metadata, and whether a restart was scheduled.

## Routine handover

Run the wrapper from a supervised service account with deployment-specific values supplied by the service unit.

```sh
scripts/boardlab-handover.sh check
scripts/boardlab-handover.sh upgrade preview
scripts/boardlab-handover.sh upgrade stable
```

The built-in upgrade path refuses to restart while any board lease is active or a scan is running. It still builds the candidate when the lab is busy and reports that the restart is waiting. The operator can rerun the handover after the lab becomes idle.

`BOARDLAB_ROOT`, `BOARDLAB_STATE_DIR`, `BOARDLAB_BIN`, `BOARDLAB_SERVICE`, and `BOARDLAB_CHANNEL` are deployment settings. Keep them in the service environment, never in the repository.

## Rollback

Rollback uses an immutable release tag or commit. First stop new work, verify that no board is locked and no scan is running, and stop the supervised service. Then set `BOARDLAB_ROLLBACK_REF` and run:

```sh
BOARDLAB_ROLLBACK_REF=v1.2.2 scripts/boardlab-handover.sh rollback
systemctl start boardlab.service
```

Confirm the Web UI and `boards updates --check` before returning the lab to users. If the build fails, restore the previous checkout and build, then start the service only after the same idle-lab check.

The wrapper is a template. It contains no hostnames, credentials, slot names, or deployment paths, and it does not modify an existing service or deployment automatically.
