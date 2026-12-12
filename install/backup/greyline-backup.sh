#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/lib.sh"
load_config

# Run a restic step with one retry on failure. Captures stderr for alerting.
# Usage: run_step <step-name> <restic args...>
run_step() {
  local name="$1"; shift
  local err rc
  for attempt in 1 2; do
    err="$(restic "$@" 2>&1 1>/dev/null)" && return 0 || rc=$?
    log "step '$name' attempt $attempt failed (rc=$rc)"
    sleep "${GREYLINE_RETRY_SLEEP:-2}"
  done
  send_alert "Greyline backup FAILED: $name" "restic $* exited $rc"$'\n\n'"$(echo "$err" | tail -n 20)"
  return 1
}

main() {
  [[ -f "$DB_FILE" ]] || { send_alert "Greyline backup FAILED: missing DB" "DB_FILE not found: $DB_FILE"; return 1; }

  run_step "backup" backup --tag greyline-monitor "$DB_FILE"
  run_step "forget" forget --keep-hourly 48 --keep-daily 30 --keep-monthly 6 --prune

  local dow="${GREYLINE_NOW_DOW:-$(date -u +%u)}"   # 1=Mon .. 7=Sun
  if [[ "$dow" == "7" ]]; then
    run_step "check" check --read-data-subset=5%
  fi

  mkdir -p "$(dirname "$HEARTBEAT_STAMP")"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$HEARTBEAT_STAMP"
  log "backup cycle complete"
}

main "$@"
