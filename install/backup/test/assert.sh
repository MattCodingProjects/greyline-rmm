#!/usr/bin/env bash
# Minimal assert helpers for the backup test harness (no bats dependency).
set -uo pipefail
_ASSERT_FAILED=0

assert_eq() {  # assert_eq <expected> <actual> <msg>
  if [[ "$1" != "$2" ]]; then
    echo "  FAIL: $3 — expected [$1], got [$2]"; _ASSERT_FAILED=1
  else echo "  ok: $3"; fi
}
assert_contains() {  # assert_contains <haystack> <needle> <msg>
  if [[ "$1" != *"$2"* ]]; then
    echo "  FAIL: $3 — [$1] does not contain [$2]"; _ASSERT_FAILED=1
  else echo "  ok: $3"; fi
}
assert_nonzero() {  # assert_nonzero <rc> <msg>
  if [[ "$1" == "0" ]]; then echo "  FAIL: $2 — expected non-zero exit"; _ASSERT_FAILED=1
  else echo "  ok: $2"; fi
}
assert_zero() {  # assert_zero <rc> <msg>
  if [[ "$1" != "0" ]]; then echo "  FAIL: $2 — expected zero exit, got $1"; _ASSERT_FAILED=1
  else echo "  ok: $2"; fi
}
finish_tests() { if [[ "$_ASSERT_FAILED" == "1" ]]; then echo "TESTS FAILED"; exit 1; else echo "ALL TESTS PASSED"; fi; }
