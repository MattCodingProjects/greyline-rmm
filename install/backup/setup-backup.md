# Greyline off-site backup — one-time setup + DR runbook

Backs up the monitor's `greyline.json` (AES-256-GCM, key=`DB_KEY`) to Cloudflare R2
via restic, hourly, with tiered retention. Data-only: `DB_KEY` is NEVER in the bucket.

## 0. Escrow DB_KEY  ← DO THIS FIRST. A backup with no escrowed key is worthless.
- On the VPS: `grep '^DB_KEY=' /opt/greyline/greyline-monitor/server/.env`
- Save that value into your password manager (1Password/Bitwarden) as "Greyline DB_KEY".
- You will also escrow `RESTIC_PASSWORD` (step 3) in the same place.

## 1. Create the R2 bucket
- Cloudflare dashboard → R2 → Create bucket (e.g. `greyline-monitor-backups`).
- Enable **bucket versioning** (Settings → Object versioning) — backstops a malicious `restic forget`.
- Create an R2 API token scoped to THIS bucket, permission Object Read & Write. Note the
  Access Key ID + Secret + your account ID (for the S3 endpoint).

## 2. Install restic on the box
- `sudo apt-get update && sudo apt-get install -y restic` (or a pinned release binary).

## 3. Generate + escrow the restic password
- `openssl rand -base64 32` → this is `RESTIC_PASSWORD`.
- Save it to your password manager next to `DB_KEY`. Both are required to recover.

## 4. Write the env file
- `sudo mkdir -p /etc/greyline`
- Copy `install/backup/greyline-backup.env.example` → `/etc/greyline/backup.env`, fill in
  the R2 endpoint/bucket/keys + `RESTIC_PASSWORD`.
- `sudo chown root:root /etc/greyline/backup.env && sudo chmod 600 /etc/greyline/backup.env`

## 5. Initialize the repo + install units
- `sudo -E bash -c 'set -a; . /etc/greyline/backup.env; restic init'`
- `sudo cp install/backup/greyline-backup*.service install/backup/greyline-backup*.timer /etc/systemd/system/`
- `sudo systemctl daemon-reload`
- `sudo systemctl enable --now greyline-backup.timer greyline-backup-watchdog.timer`

## 6. First backup + verify
- `sudo systemctl start greyline-backup.service`
- `sudo journalctl -u greyline-backup.service -n 30` → "backup cycle complete".
- `sudo -E bash -c 'set -a; . /etc/greyline/backup.env; restic snapshots'` → a snapshot listed.

## 7. Restore drill (ACCEPTANCE GATE — run the restore drill before declaring done)
- This restore drill verifies end-to-end recoverability without touching production data.
- `sudo -E bash -c 'set -a; . /etc/greyline/backup.env; export DB_KEY=<from-escrow>; \
   install/backup/greyline-restore.sh <snapshot-id> --staging /tmp/drill'`
- Confirm: "blob verified — decrypts with DB_KEY" + "Staged at: /tmp/drill/…".
- Do NOT `--apply` during the drill; staging-only proves recoverability.

## 8. Full-box-loss recovery (reference — when the VPS is gone)
1. Provision a fresh VPS; install Node, restic, Caddy; clone the repos to `/opt/greyline/`.
2. Restore `server/.env` from your secret escrow (it holds `DB_KEY` + other secrets).
3. `restic restore <latest> --target /tmp/r` → copy `greyline.json` into `server/`.
4. `node install/backup/greyline-verify-blob.js server/greyline.json` (with `DB_KEY` set) → OK.
5. Start services (systemd units), re-point Cloudflare DNS to the new IP, confirm agents reconnect.
