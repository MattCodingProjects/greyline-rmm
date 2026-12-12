#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
LIB="$HERE/../lib.sh"

echo "load_config fails fast when a required var is missing"
( set +e
  env -i bash -c "source '$LIB'; RESTIC_REPOSITORY=x RESTIC_PASSWORD=p DB_FILE=/tmp/x ALERT_EMAIL= require_env ALERT_EMAIL" 2>/tmp/lib_err
  echo $? >/tmp/lib_rc )
assert_nonzero "$(cat /tmp/lib_rc)" "require_env exits non-zero on empty var"
assert_contains "$(cat /tmp/lib_err)" "ALERT_EMAIL" "error names the missing var"

echo "require_env passes when set"
( set +e
  env -i bash -c "source '$LIB'; FOO=bar require_env FOO"; echo $? >/tmp/lib_rc2 )
assert_zero "$(cat /tmp/lib_rc2)" "require_env exits zero when var is set"

echo "log writes a timestamped line to stderr"
out="$(env -i bash -c "source '$LIB'; log hello" 2>&1)"
assert_contains "$out" "hello" "log emits the message"

echo "load_config returns non-zero on a missing var (no set -e in caller)"
( set +e
  env -i bash -c "source '$LIB'; RESTIC_REPOSITORY=r RESTIC_PASSWORD=p DB_FILE=/tmp/x load_config"  # ALERT_EMAIL missing
  echo $? >/tmp/lib_rc3 )
assert_nonzero "$(cat /tmp/lib_rc3)" "load_config fails when ALERT_EMAIL is missing"

echo "load_config returns zero when all required vars present"
( set +e
  env -i bash -c "source '$LIB'; RESTIC_REPOSITORY=r RESTIC_PASSWORD=p DB_FILE=/tmp/x ALERT_EMAIL=o load_config"
  echo $? >/tmp/lib_rc4 )
assert_zero "$(cat /tmp/lib_rc4)" "load_config succeeds when all required vars present"

finish_tests
