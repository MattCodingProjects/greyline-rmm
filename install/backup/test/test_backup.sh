#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
BACKUP="$HERE/../greyline-backup.sh"

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export RESTIC_REPOSITORY="$WORK/repo"
export RESTIC_PASSWORD="testpass"
export DB_FILE="$WORK/greyline.json"
export ALERT_EMAIL="ops@example.com"
export HEARTBEAT_STAMP="$WORK/heartbeat"
STUB="$WORK/mailer"; REC="$WORK/mail_rec"
printf '#!/usr/bin/env bash\necho "SUB=%s" >> "%s"\n' '${MAIL_SUBJECT}' "$REC" >"$STUB"; chmod +x "$STUB"
export GREYLINE_MAILER_CMD="$STUB"
export GREYLINE_RETRY_SLEEP=0   # keep the retry-on-failure path fast in tests

echo "data" > "$DB_FILE"
restic init >/dev/null 2>&1

echo "happy path: backup creates a snapshot + touches heartbeat, no alert"
GREYLINE_NOW_DOW=3 bash "$BACKUP"; rc=$?
assert_zero "$rc" "backup exits zero on success"
snaps="$(restic snapshots --json 2>/dev/null | grep -c '"short_id"' || true)"
assert_eq "1" "$snaps" "exactly one snapshot exists"
[[ -f "$HEARTBEAT_STAMP" ]] && hb=yes || hb=no
assert_eq "yes" "$hb" "heartbeat stamp was touched"
[[ -f "$REC" ]] && alerted=yes || alerted=no
assert_eq "no" "$alerted" "no alert on success"

echo "sunday runs check; non-sunday does not (smoke: both still succeed)"
GREYLINE_NOW_DOW=7 bash "$BACKUP"; assert_zero "$?" "sunday run (with check) succeeds"

echo "failure path: a bad repo alerts once and exits non-zero"
rm -f "$REC"
( export RESTIC_REPOSITORY="$WORK/nonexistent-repo"
  GREYLINE_NOW_DOW=3 bash "$BACKUP" ); rc=$?
assert_nonzero "$rc" "backup exits non-zero when restic fails"
[[ -f "$REC" ]] && alerted=yes || alerted=no
assert_eq "yes" "$alerted" "a failure alert was sent"

echo "missing config fails fast"
( env -i RESTIC_PASSWORD=p DB_FILE=/tmp/x ALERT_EMAIL=o bash "$BACKUP" ); assert_nonzero "$?" "missing RESTIC_REPOSITORY → non-zero"

finish_tests
