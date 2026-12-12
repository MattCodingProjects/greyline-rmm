#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/lib.sh"
load_config

now="${GREYLINE_NOW_EPOCH:-$(date -u +%s)}"
max_age=$(( MAX_AGE_HOURS * 3600 ))

if [[ ! -f "$HEARTBEAT_STAMP" ]]; then
  send_alert "Greyline backup WATCHDOG: no heartbeat" \
    "Heartbeat stamp $HEARTBEAT_STAMP is missing — backups may have never run."
  exit 1
fi

# stat mtime: try GNU (-c %Y) FIRST, fall back to BSD (-f %m). Order matters:
# on Linux `stat -f %m` succeeds in *filesystem* mode with non-numeric output
# (it never errors), so a BSD-first `||` would never fall through and the age
# arithmetic would crash in prod. GNU `-c %Y` errors on BSD, so GNU-first is safe
# on both: Linux takes the first branch, macOS falls through to the second.
mtime="$(stat -c %Y "$HEARTBEAT_STAMP" 2>/dev/null || stat -f %m "$HEARTBEAT_STAMP")"
age=$(( now - mtime ))
if (( age > max_age )); then
  send_alert "Greyline backup WATCHDOG: stale heartbeat" \
    "Last successful backup was $(( age / 3600 ))h ago (threshold ${MAX_AGE_HOURS}h). The backup timer may be failing or disabled."
  exit 1
fi
log "watchdog OK — last backup $(( age / 3600 ))h ago"
