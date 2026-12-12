#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
WD="$HERE/../greyline-backup-watchdog.sh"

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export RESTIC_REPOSITORY=r RESTIC_PASSWORD=p DB_FILE=/tmp/x ALERT_EMAIL=ops@example.com
export HEARTBEAT_STAMP="$WORK/hb" MAX_AGE_HOURS=25
STUB="$WORK/mailer"; REC="$WORK/rec"
printf '#!/usr/bin/env bash\necho "SUB=%s" >> "%s"\n' '${MAIL_SUBJECT}' "$REC" >"$STUB"; chmod +x "$STUB"
export GREYLINE_MAILER_CMD="$STUB"

NOW=1750000000
echo "missing stamp → alert"
GREYLINE_NOW_EPOCH=$NOW bash "$WD" || true
[[ -f "$REC" ]] && a=yes || a=no; assert_eq "yes" "$a" "missing heartbeat alerts"

echo "fresh stamp → silent"
rm -f "$REC"; touch "$HEARTBEAT_STAMP"
# set mtime to 1h ago
python3 -c "import os,sys; os.utime('$HEARTBEAT_STAMP', ($NOW-3600,$NOW-3600))"
GREYLINE_NOW_EPOCH=$NOW bash "$WD"; assert_zero "$?" "fresh heartbeat exits zero"
[[ -f "$REC" ]] && a=yes || a=no; assert_eq "no" "$a" "fresh heartbeat is silent"

echo "stale stamp (>25h) → alert"
rm -f "$REC"
python3 -c "import os; os.utime('$HEARTBEAT_STAMP', ($NOW-26*3600,$NOW-26*3600))"
GREYLINE_NOW_EPOCH=$NOW bash "$WD" || true
[[ -f "$REC" ]] && a=yes || a=no; assert_eq "yes" "$a" "stale heartbeat alerts"

finish_tests
