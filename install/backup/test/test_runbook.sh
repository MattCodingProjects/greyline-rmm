#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
RB="$HERE/../setup-backup.md"
body="$(cat "$RB")"
assert_contains "$body" "Escrow DB_KEY" "runbook makes DB_KEY escrow an explicit step"
assert_contains "$body" "bucket versioning" "runbook enables R2 bucket versioning"
assert_contains "$body" "restic init" "runbook initializes the repo"
assert_contains "$body" "chmod 600" "runbook locks down the env file"
assert_contains "$body" "systemctl enable --now greyline-backup.timer" "runbook enables the timer"
assert_contains "$body" "restore drill" "runbook includes the restore-drill acceptance gate"
assert_contains "$body" "Full-box-loss" "runbook documents full-box-loss recovery"
finish_tests
