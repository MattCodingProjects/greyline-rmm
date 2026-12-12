#!/usr/bin/env bash
# Shared helpers for the Greyline backup scripts. Source this; do not execute.
# All config comes from the environment (prod: an EnvironmentFile sourced by systemd).

log() { echo "[greyline-backup $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*" >&2; }

# require_env VAR — returns 1 (with a clear message) if VAR is unset or empty.
require_env() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    log "ERROR: required environment variable '$name' is unset or empty"
    return 1
  fi
}

# load_config — validate all env this suite needs. Fail fast + loud.
load_config() {
  require_env RESTIC_REPOSITORY || return 1
  require_env RESTIC_PASSWORD || return 1
  require_env DB_FILE || return 1
  require_env ALERT_EMAIL || return 1
  : "${HEARTBEAT_STAMP:=/var/lib/greyline/backup-heartbeat}"
  : "${MAX_AGE_HOURS:=25}"
  # GREYLINE_MAILER_CMD lets tests stub the mailer. Default = the node mailer.
  : "${GREYLINE_MAILER_CMD:=node $(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/greyline-backup-mailer.js}"
}

# send_alert SUBJECT BODY — fire one alert through GREYLINE_MAILER_CMD.
# Subject/body are passed via env so secrets never hit argv/ps.
send_alert() {
  local subject="$1" body="$2"
  log "ALERT: $subject"
  MAIL_SUBJECT="$subject" MAIL_BODY="$body" MAIL_TO="${ALERT_EMAIL:-}" \
    ${GREYLINE_MAILER_CMD} || log "WARNING: mailer command failed"
}
