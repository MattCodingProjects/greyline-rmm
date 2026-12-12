#!/usr/bin/env bash
#
# upgrade-mac.sh — in-place upgrade of the live macOS client agent.
#
# Swaps the deployed PyInstaller bundle at /usr/local/greyline-agent/GreylineAgent.app
# for a freshly built one, PRESERVING the existing .env / CLIENT_ID (which live
# at /usr/local/greyline-agent/.env, outside the bundle).
#
# Unlike install-mac.sh, this does NOT rewrite .env, so the agent keeps its
# identity. Use this for redeploys on an already-enrolled machine; use
# install-mac.sh only for a fresh customer install.
#
# Handles the iCloud-fileprovider xattr gotcha: a bundle built inside
# ~/Documents inherits com.apple.fileprovider.fpfs#P xattrs that make launchd
# refuse to bootstrap with "Input/output error". We strip them and re-sign
# ad-hoc as part of the swap.
#
# Usage:  sudo ./upgrade-mac.sh [path/to/GreylineAgent.app]
# Default source: ../dist/GreylineAgent.app relative to this script.
set -euo pipefail

INSTALL_DIR="/usr/local/greyline-agent"
APP_DEST="${INSTALL_DIR}/GreylineAgent.app"
PLIST="/Library/LaunchDaemons/com.greyline.agent.plist"
LABEL="system/com.greyline.agent"
LOG="/var/log/greyline-agent.log"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_APP="${1:-${SCRIPT_DIR}/../dist/GreylineAgent.app}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "ERROR: must run as root (use sudo)." >&2
  exit 1
fi
if [[ ! -d "${SRC_APP}" ]]; then
  echo "ERROR: source bundle not found: ${SRC_APP}" >&2
  echo "Build it first: (cd client-agent && .venv/bin/pyinstaller --clean --noconfirm GreylineAgent.spec)" >&2
  exit 1
fi
if [[ ! -f "${INSTALL_DIR}/.env" ]]; then
  echo "ERROR: ${INSTALL_DIR}/.env not found — this is an UPGRADE script for an" >&2
  echo "already-installed agent. For a fresh install use install-mac.sh." >&2
  exit 1
fi

echo "[upgrade] source bundle : ${SRC_APP}"
echo "[upgrade] destination   : ${APP_DEST}"
echo "[upgrade] preserving    : ${INSTALL_DIR}/.env (and .agent_id)"

echo "[upgrade] backing up current bundle -> ${APP_DEST}.bak"
rm -rf "${APP_DEST}.bak"
[[ -d "${APP_DEST}" ]] && cp -R "${APP_DEST}" "${APP_DEST}.bak"

echo "[upgrade] stopping service"
launchctl bootout "${LABEL}" 2>/dev/null || echo "[upgrade]   (service was not loaded)"

# bootout of a LIVE service is asynchronous: launchd keeps the label reserved
# while it tears the old job down. Bootstrapping into that half-released domain
# returns a generic "Bootstrap failed: 5: Input/output error" (errno 5). Wait for
# the label to fully disappear before we swap + re-bootstrap.
echo "[upgrade] waiting for old service to fully unload..."
for _ in $(seq 1 30); do
  launchctl print "${LABEL}" >/dev/null 2>&1 || break
  sleep 0.5
done

# Force-materialize the source bundle: if it lives in iCloud Drive (~/Documents)
# some files may be dataless placeholders. Reading every byte faults them in so
# the copy gets real content — otherwise launchd bootstrap EIOs trying to exec
# an incomplete binary.
echo "[upgrade] materializing source bundle"
find "${SRC_APP}" -type f -exec cat {} + > /dev/null 2>&1 || true

echo "[upgrade] swapping bundle (cp -R, matches install-mac.sh)"
rm -rf "${APP_DEST}"
cp -R "${SRC_APP}" "${APP_DEST}"

echo "[upgrade] stripping xattrs + ad-hoc re-signing"
xattr -cr "${APP_DEST}"
codesign --force --deep --sign - "${APP_DEST}"
chown -R root:wheel "${APP_DEST}"

echo "[upgrade] starting service"
# Even after the old job unloads, launchd can briefly still return EIO right
# after a bundle swap. Retry a few times (re-booting-out between tries) before
# giving up, so a transient race doesn't leave the agent down.
bootstrap_ok=0
for attempt in $(seq 1 10); do
  if launchctl bootstrap system "${PLIST}" 2>/tmp/greyline-bootstrap.err; then
    bootstrap_ok=1
    break
  fi
  echo "[upgrade]   bootstrap attempt ${attempt} failed: $(cat /tmp/greyline-bootstrap.err); retrying in 1s..."
  launchctl bootout "${LABEL}" >/dev/null 2>&1 || true
  sleep 1
done
if [[ "${bootstrap_ok}" -ne 1 ]]; then
  echo "ERROR: launchctl bootstrap failed after 10 attempts. Last error:" >&2
  cat /tmp/greyline-bootstrap.err >&2
  exit 1
fi

echo "[upgrade] waiting for agent to come up..."
sleep 5
echo "----- last 20 lines of ${LOG} -----"
tail -20 "${LOG}" 2>/dev/null || echo "(no log yet)"
echo "------------------------------------"
echo "[upgrade] done. Verify the agent connected above, then confirm the token persisted:"
echo "          sudo grep -oE '^[A-Z_]+=' ${INSTALL_DIR}/.env   # expect AGENT_TOKEN present"
