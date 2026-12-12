#!/usr/bin/env bash
# Audit Greyline service .env files for secrets left at a .env.example placeholder
# default, or matching a weak/placeholder pattern. The "same-pass" check after the
# DB_KEY rotation: surface any other prod secret that is still a public default.
#
# READ-ONLY. Prints KEY NAMES and a verdict ONLY — it never prints the secret
# VALUES, so it is safe to run and paste the output. Always exits 0 (report tool).
#
# Usage (run on the VPS, as a user that can read the .env files, e.g. deploy):
#   bash audit-env-secrets.sh                 # scan every repo under /opt/greyline/*/
#   bash audit-env-secrets.sh DIR [DIR ...]   # scan specific repo dirs
#
# Verdicts:
#   [STILL DEFAULT]    the .env value is byte-equal to the .env.example default
#                      (a public placeholder still in production) — ROTATE.
#   [WEAK/PLACEHOLDER] the .env value matches a placeholder/weak pattern — review.
#
# A value that encrypts data (e.g. a DB key) must be ROTATED carefully, not just
# swapped — see docs/superpowers/runbooks/2026-06-30-db-key-rotation.md.
set -uo pipefail

PLACEHOLDER='change[-_ ]?me|your-?app-?password|your-?domain|yourdomain|your-?(secret|token|key|password)|example\.com|replace[-_ ]?me|placeholder|^test-|^changeme$|xxxx+|123456|<value>|^secret$|^password$'
# Only secret-bearing keys are worth flagging — pure config (HOST/PORT/ORIGIN/
# BASE_URL) at a default is normal. DATABASE_URL/REDIS_URL embed credentials.
SECRET_KEY='KEY|TOKEN|SECRET|PASS|CRED|PRIVATE|HMAC|SIGN|DATABASE_URL|REDIS_URL'

flagged=0

audit_one() {
  dir="${1%/}"
  env="$dir/.env"; ex="$dir/.env.example"
  [ -f "$env" ] || return 0
  echo "### $dir"
  [ -f "$ex" ] || echo "  (no .env.example to diff against — pattern check only)"
  # Read .env in the current shell (redirection, not a pipe) so the counter sticks.
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue;; esac
    case "$line" in *=*) : ;; *) continue;; esac
    k=${line%%=*}; v=${line#*=}
    k=$(printf '%s' "$k" | tr -d '[:space:]')
    [ -n "$k" ] || continue
    # Only evaluate secret-bearing keys; skip pure config to keep the report sharp.
    printf '%s' "$k" | grep -qiE "$SECRET_KEY" || continue
    ev=''
    [ -f "$ex" ] && ev=$(grep -E "^${k}=" "$ex" 2>/dev/null | head -1 | cut -d= -f2-)
    if [ -n "$ev" ] && [ "$v" = "$ev" ]; then
      echo "  [SECRET — STILL DEFAULT]     $k  (value == .env.example default — ROTATE)"
      flagged=$((flagged + 1))
    elif [ -n "$v" ] && printf '%s' "$v" | grep -qiE "$PLACEHOLDER"; then
      echo "  [SECRET — WEAK/PLACEHOLDER]  $k  (value matches a placeholder pattern)"
      flagged=$((flagged + 1))
    fi
  done < "$env"
}

if [ "$#" -gt 0 ]; then
  for d in "$@"; do audit_one "$d"; done
else
  # Some repos keep .env at the root (chatbot/fixit/PSR); the monitor keeps it in
  # server/. Scan both so no service is silently skipped (a miss reads as "clean").
  for d in /opt/greyline/*/; do
    audit_one "${d%/}"
    [ -f "${d%/}/server/.env" ] && audit_one "${d%/}/server"
  done
fi

echo
if [ "$flagged" -eq 0 ]; then
  echo "OK — no leftover placeholder/default secrets in the scanned .env files."
else
  echo "Flagged $flagged key(s) above. Rotate any that are real secrets."
fi
echo "Manual follow-up: confirm PSR's at-rest DB encryption key is not a default"
echo "(PSR is a Python service — check its .env/config + matching .example)."
