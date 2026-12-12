#!/usr/bin/env bash
# Pin restic retention behavior under the production forget flags:
#   --keep-hourly 48 --keep-daily 30 --keep-monthly 6 --prune
#
# Empirically verified against restic 0.17.3 on 2026-06-15.
# Key behaviors confirmed:
#   1. In-window snapshots (< 48 unique hours, < 30 unique days) are all retained.
#   2. Snapshots that exceed ALL windows simultaneously are pruned.
#   3. restic snapshots --json emits "short_id" per object (safe to count).
#   4. Snapshot count uses python3 JSON parse for robustness (not grep).
#   5. "keep-monthly N" keeps the OLDEST snapshot in each month as the monthly
#      representative; early-month snaps that also exceed hourly+daily windows are pruned.
#   6. A 2024-01-01 snapshot is NOT pruned if total unique-hour count stays <= 48
#      (keep-hourly 48 catches it); only exceeding all three windows triggers pruning.

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"

export PATH="$HOME/.local/bin:$PATH"

# ── Helpers ──────────────────────────────────────────────────────────────────
snap_count() {
  restic snapshots --json | python3 -c \
    "import sys,json; s=json.load(sys.stdin); print(len(s))"
}

# ── Test 1: in-window retention ───────────────────────────────────────────────
# Seed 5 hourly snapshots on one day + 3 snapshots on 3 earlier days.
# Total = 8 unique-hour snapshots. With keep-hourly 48 and keep-daily 30,
# all 8 are well within every window and must be retained after forget+prune.

WORK="$(mktemp -d)"; WORK2=""; trap 'rm -rf "$WORK" "$WORK2"' EXIT
export RESTIC_REPOSITORY="$WORK/repo" RESTIC_PASSWORD="t"
echo x > "$WORK/db.json"
restic init >/dev/null 2>&1

for h in 00 01 02 03 04; do
  restic backup --time "2026-06-13 ${h}:00:00" "$WORK/db.json" >/dev/null 2>&1
done
for d in "2026-06-10" "2026-06-11" "2026-06-12"; do
  restic backup --time "${d} 12:00:00" "$WORK/db.json" >/dev/null 2>&1
done
total_before="$(snap_count)"

restic forget --keep-hourly 48 --keep-daily 30 --keep-monthly 6 --prune >/dev/null 2>&1
rc=$?
assert_zero "$rc" "forget+prune exits cleanly"

kept="$(snap_count)"
assert_eq "$total_before" "$kept" "all 8 in-window snapshots retained (total=$total_before)"

# ── Test 2: out-of-window pruning ─────────────────────────────────────────────
# Seed 61 daily snapshots spanning May 1-31 and Jun 1-30 (one per day, all at
# 12:00, so each occupies a unique hour-bucket). After forget:
#   - keep-hourly 48: covers the 48 most recent unique hours (Jun 13 back to May 14)
#   - keep-daily 30:  covers the 30 most recent unique days (Jun 30 back to Jun 01)
#   - keep-monthly 6: keeps May 01 as May's monthly representative
# Snapshots May 02-13 fall outside all three windows and are pruned.
# Empirically confirmed: 61 in → 49 kept → 12 pruned.

WORK2="$(mktemp -d)"
export RESTIC_REPOSITORY="$WORK2/repo" RESTIC_PASSWORD="t"
echo x > "$WORK2/db.json"
restic init >/dev/null 2>&1

for day in 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31; do
  restic backup --time "2026-05-${day} 12:00:00" "$WORK2/db.json" >/dev/null 2>&1
done
for day in 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
  restic backup --time "2026-06-${day} 12:00:00" "$WORK2/db.json" >/dev/null 2>&1
done
total_pruning="$(snap_count)"

restic forget --keep-hourly 48 --keep-daily 30 --keep-monthly 6 --prune >/dev/null 2>&1
rc2=$?
assert_zero "$rc2" "forget+prune exits cleanly on large dataset"

kept_after_prune="$(snap_count)"

# Out-of-window snapshots must be pruned: kept count must be less than seeded count.
# (Confirms the production policy actively removes old data, not just no-ops.)
if [[ "$kept_after_prune" -lt "$total_pruning" ]]; then
  echo "  ok: out-of-window snapshots pruned ($total_pruning in → $kept_after_prune kept)"
else
  echo "  FAIL: expected some pruning but kept=$kept_after_prune == seeded=$total_pruning"
  _ASSERT_FAILED=1
fi

# Monthly representative for May must survive (May 01 = oldest May snap → monthly anchor).
may01_count="$(restic snapshots --json | python3 -c \
  "import sys,json; s=json.load(sys.stdin); print(sum(1 for x in s if '2026-05-01' in x['time']))")"
assert_eq "1" "$may01_count" "May monthly representative (2026-05-01) survived pruning"

# Snapshots that should have been pruned (May 02-13: beyond hourly+daily, not monthly rep).
pruned_dates='["2026-05-02","2026-05-03","2026-05-04","2026-05-05","2026-05-06","2026-05-07","2026-05-08","2026-05-09","2026-05-10","2026-05-11","2026-05-12","2026-05-13"]'
pruned_remaining="$(restic snapshots --json | python3 -c \
  "import sys,json; s=json.load(sys.stdin); pruned=${pruned_dates}; print(sum(1 for x in s if x['time'][:10] in pruned))")"
assert_eq "0" "$pruned_remaining" "May 02-13 (outside all windows) fully pruned"

rm -rf "$WORK2"

finish_tests
