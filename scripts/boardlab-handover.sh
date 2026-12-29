#!/usr/bin/env bash
# This file is an instructions-only template. It deliberately performs no
# checkout, fetch, build, restart, or rollback operation.
set -euo pipefail

cat <<'TEXT'
BoardLab update handover template

Before changing a deployment, an operator must verify that the lab is idle,
no board lease or scan is active, and the supervised service is stopped. Record
the current immutable commit or release tag, then perform the deployment steps
from docs/update-handover.md using the site's approved wrapper. This template
does not execute commands or alter a checkout.
TEXT
