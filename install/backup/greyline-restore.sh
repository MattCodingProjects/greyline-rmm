#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/lib.sh"

# Restore needs the repo creds but not the alert path; validate just what it uses.
require_env RESTIC_REPOSITORY
require_env RESTIC_PASSWORD

SNAP="${1:-}"
STAGING=""; APPLY=0
shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --staging) STAGING="${2:?--staging requires a path argument}"; shift 2;;
    --apply) APPLY=1; shift;;
    *) log "unknown arg: $1"; exit 2;;
  esac
done

if [[ -z "$SNAP" ]]; then
  echo "Available snapshots (newest last):"
  restic snapshots
  echo; echo "Restore with: $0 <snapshot-id> [--staging DIR] [--apply]"
  exit 0
fi

AUTO_STAGING=0
if [[ -z "$STAGING" ]]; then STAGING="$(mktemp -d)"; AUTO_STAGING=1; fi
log "restoring snapshot $SNAP to staging: $STAGING"
restic restore "$SNAP" --target "$STAGING"
RESTORED="$(find "$STAGING" -name greyline.json | head -1)"
[[ -n "$RESTORED" ]] || { log "ERROR: no greyline.json in snapshot $SNAP"; exit 1; }
log "restored file: $RESTORED"

if [[ -n "${DB_KEY:-}" ]]; then
  if node "$HERE/greyline-verify-blob.js" "$RESTORED"; then
    log "blob verified — decrypts with DB_KEY"
  else
    log "ERROR: restored blob did NOT verify with DB_KEY — refusing to apply (would wipe data on next load)."
    exit 1
  fi
else
  log "DB_KEY not set — skipping decrypt verification (byte-restore only). The operator is responsible for key correctness."
fi

if [[ "$APPLY" != "1" ]]; then
  echo "Staged at: $RESTORED"
  echo "Review it, then re-run with --apply to drop it into the live DB."
  exit 0
fi

: "${DB_FILE:?DB_FILE must point at the live greyline.json for --apply}"
echo "About to OVERWRITE the live DB: $DB_FILE"
read -r -p "Type 'yes' to stop the monitor, back up the current file, and apply: " ans
if [[ "$ans" != "yes" ]]; then log "aborted by operator — live file untouched"; exit 0; fi

cleanup_staging() { [[ "$AUTO_STAGING" == "1" && -n "${STAGING:-}" ]] && rm -rf "$STAGING"; }

if [[ "${GREYLINE_SKIP_SYSTEMCTL:-0}" != "1" ]]; then
  trap 'sudo systemctl start greyline-monitor || true' EXIT
  sudo systemctl stop greyline-monitor
fi
# Back up the CURRENT live file AFTER stopping — no race with a live save
if [[ -f "$DB_FILE" ]]; then cp -p "$DB_FILE" "${DB_FILE}.pre-restore"; log "current file saved to ${DB_FILE}.pre-restore"; fi
cp -p "$RESTORED" "$DB_FILE"
if [[ "${GREYLINE_SKIP_SYSTEMCTL:-0}" != "1" ]]; then
  sudo systemctl start greyline-monitor
  trap - EXIT
fi
cleanup_staging
log "restore applied. Verify the dashboard loads and an agent is online."
