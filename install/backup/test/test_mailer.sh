#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
LIB="$HERE/../lib.sh"

# send_alert routes through GREYLINE_MAILER_CMD; stub it to record the call.
STUB="/tmp/greyline_mailer_stub.$$"
REC="/tmp/greyline_mailer_rec.$$"
cat >"$STUB" <<EOF
#!/usr/bin/env bash
echo "SUBJECT=\${MAIL_SUBJECT} TO=\${MAIL_TO} BODY=\${MAIL_BODY}" > "$REC"
EOF
chmod +x "$STUB"

( export GREYLINE_MAILER_CMD="$STUB"
  export RESTIC_REPOSITORY=r RESTIC_PASSWORD=p DB_FILE=/tmp/x ALERT_EMAIL=ops@example.com
  source "$LIB"
  load_config
  send_alert "Backup FAILED" "step=backup rc=1" )

rec="$(cat "$REC")"
assert_contains "$rec" "SUBJECT=Backup FAILED" "alert subject reaches the mailer"
assert_contains "$rec" "TO=ops@example.com" "alert recipient is ALERT_EMAIL"
assert_contains "$rec" "BODY=step=backup rc=1" "alert body reaches the mailer"
rm -f "$STUB" "$REC"

# The real mailer script is syntactically valid node.
node --check "$HERE/../greyline-backup-mailer.js"
assert_zero "$?" "mailer is valid node"

finish_tests
