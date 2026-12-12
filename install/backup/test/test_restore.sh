#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/assert.sh"
RESTORE="$HERE/../greyline-restore.sh"
VERIFY="$HERE/../greyline-verify-blob.js"

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export RESTIC_REPOSITORY="$WORK/repo" RESTIC_PASSWORD="t"
export DB_FILE="$WORK/server/greyline.json"
mkdir -p "$WORK/server"

# Build a real encrypted blob with a known DB_KEY using the monitor's format.
export DB_KEY="unit-test-key"
node -e '
const c=require("crypto"); const key=c.createHash("sha256").update(process.env.DB_KEY).digest();
const iv=c.randomBytes(12); const ci=c.createCipheriv("aes-256-gcm",key,iv);
const pt=JSON.stringify({clients:{},companies:{},alerts:[]});
const enc=Buffer.concat([ci.update(pt,"utf8"),ci.final()]); const tag=ci.getAuthTag();
process.stdout.write(Buffer.concat([iv,tag,enc]).toString("base64"));
' > "$DB_FILE"
ORIG_SHA="$(shasum -a 256 "$DB_FILE" | awk '{print $1}')"

restic init >/dev/null 2>&1
restic backup "$DB_FILE" >/dev/null 2>&1
SNAP="$(restic snapshots --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[0].short_id))')"

echo "verifier: a valid blob with the right key passes"
DB_KEY="unit-test-key" node "$VERIFY" "$DB_FILE"; assert_zero "$?" "verify passes on valid blob+key"
echo "verifier: a wrong key fails loudly"
( DB_KEY="wrong" node "$VERIFY" "$DB_FILE" ); assert_nonzero "$?" "verify fails on wrong key"
echo "verifier: a corrupt blob fails loudly"
echo "not-base64-gcm" > "$WORK/corrupt"; ( DB_KEY="unit-test-key" node "$VERIFY" "$WORK/corrupt" ); assert_nonzero "$?" "verify fails on corrupt blob"

echo "restore (no arg) lists snapshots"
out="$(bash "$RESTORE" 2>&1)"; assert_contains "$out" "$SNAP" "snapshot id appears in listing"

echo "restore <snap> to staging reproduces exact bytes + verifies"
STAGE="$WORK/stage"
DB_KEY="unit-test-key" bash "$RESTORE" "$SNAP" --staging "$STAGE"; assert_zero "$?" "restore-to-staging succeeds"
RESTORED="$(find "$STAGE" -name greyline.json | head -1)"
NEW_SHA="$(shasum -a 256 "$RESTORED" | awk '{print $1}')"
assert_eq "$ORIG_SHA" "$NEW_SHA" "restored bytes match the original exactly"

echo "restore --apply without confirmation does NOT overwrite"
LIVE="$WORK/server/greyline.json"; echo "LIVE-CONTENT" > "$LIVE"
printf 'no\n' | DB_KEY="unit-test-key" GREYLINE_SKIP_SYSTEMCTL=1 bash "$RESTORE" "$SNAP" --apply --staging "$STAGE" >/dev/null 2>&1 || true
assert_eq "LIVE-CONTENT" "$(cat "$LIVE")" "live file untouched when operator declines"

echo "restore --apply yes overwrites with the restored bytes (systemctl skipped)"
LIVE2="$WORK/server/greyline.json"; echo "OLD-LIVE" > "$LIVE2"
printf 'yes\n' | DB_KEY="unit-test-key" GREYLINE_SKIP_SYSTEMCTL=1 bash "$RESTORE" "$SNAP" --apply --staging "$STAGE" >/dev/null 2>&1
NEW2_SHA="$(shasum -a 256 "$LIVE2" | awk '{print $1}')"
assert_eq "$ORIG_SHA" "$NEW2_SHA" "live file now matches the restored snapshot bytes"
[[ -f "${LIVE2}.pre-restore" ]] && pr=yes || pr=no
assert_eq "yes" "$pr" "the prior live file was saved to .pre-restore"
assert_eq "OLD-LIVE" "$(cat "${LIVE2}.pre-restore")" "pre-restore holds the prior content"

echo "restore --apply with a WRONG DB_KEY refuses to overwrite"
echo "KEEP-ME" > "$LIVE2"
printf 'yes\n' | DB_KEY="wrong-key" GREYLINE_SKIP_SYSTEMCTL=1 bash "$RESTORE" "$SNAP" --apply --staging "$WORK/stage2" >/dev/null 2>&1 || true
assert_eq "KEEP-ME" "$(cat "$LIVE2")" "wrong DB_KEY → live file untouched (verify blocked apply)"

finish_tests
