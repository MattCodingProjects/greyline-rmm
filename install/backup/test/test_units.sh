#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
D="$HERE/.."

assert_contains "$(cat "$D/greyline-backup.timer")" "OnCalendar=hourly" "backup timer is hourly"
assert_contains "$(cat "$D/greyline-backup.timer")" "Persistent=true" "backup timer is Persistent"
assert_contains "$(cat "$D/greyline-backup.service")" "greyline-backup.sh" "backup service runs the worker"
assert_contains "$(cat "$D/greyline-backup.service")" "EnvironmentFile=" "backup service loads an env file"
assert_contains "$(cat "$D/greyline-backup.service")" "Type=oneshot" "backup service is oneshot"
assert_contains "$(cat "$D/greyline-backup-watchdog.timer")" "OnCalendar=" "watchdog timer has a schedule"
assert_contains "$(cat "$D/greyline-backup-watchdog.service")" "greyline-backup-watchdog.sh" "watchdog service runs the watchdog"

# env template must cover every var lib.sh requires.
for v in RESTIC_REPOSITORY RESTIC_PASSWORD DB_FILE ALERT_EMAIL HEARTBEAT_STAMP MAX_AGE_HOURS; do
  assert_contains "$(cat "$D/greyline-backup.env.example")" "$v" "env template documents $v"
done
# S3/R2 creds restic needs
for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
  assert_contains "$(cat "$D/greyline-backup.env.example")" "$v" "env template documents $v"
done

finish_tests
