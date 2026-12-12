#!/usr/bin/env bash
# Runs every test_*.sh in this dir. Requires restic on PATH (brew install restic).
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
if ! command -v restic >/dev/null 2>&1; then
  echo "restic not found — install it (brew install restic) to run the backup harness."; exit 2
fi
rc=0
for t in test_*.sh; do
  echo "=== $t ==="
  bash "$t" || rc=1
done
exit "$rc"
