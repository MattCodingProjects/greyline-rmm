#!/bin/bash
#
# Greyline Agent — macOS installer
#
# Installs the agent to /usr/local/greyline-agent/ and registers a launchd
# daemon (com.greyline.agent) that runs it as root with auto-restart on crash.
#
# Run with: sudo ./install-mac.sh
#
# Required env vars (or prompted):
#   AGENT_KEY   — shared secret with the server's .env
#   SERVER_URL  — e.g. https://greyline-server.example.com
#
# Optional:
#   CLIENT_ID   (default: c-<short-uuid>)
#   CLIENT_NAME (default: machine's hostname)

set -euo pipefail

INSTALL_DIR="/usr/local/greyline-agent"
PLIST_DST="/Library/LaunchDaemons/com.greyline.agent.plist"
LABEL="com.greyline.agent"
LOG_PATH="/var/log/greyline-agent.log"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Pre-flight ───────────────────────────────────────────────────────────────

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "ERROR: this installer is macOS-only (detected: $(uname -s))" >&2
    exit 1
fi

if [[ $EUID -ne 0 ]]; then
    echo "ERROR: must run as root (sudo ./install-mac.sh)" >&2
    exit 1
fi

if [[ ! -d "$SCRIPT_DIR/GreylineAgent.app" ]]; then
    echo "ERROR: GreylineAgent.app not found next to this script ($SCRIPT_DIR)" >&2
    echo "       expected layout:" >&2
    echo "         install-mac.sh" >&2
    echo "         com.greyline.agent.plist" >&2
    echo "         GreylineAgent.app/" >&2
    exit 1
fi

if [[ ! -f "$SCRIPT_DIR/com.greyline.agent.plist" ]]; then
    echo "ERROR: com.greyline.agent.plist not found next to this script" >&2
    exit 1
fi

# ── Collect config ───────────────────────────────────────────────────────────

if [[ -z "${AGENT_KEY:-}" ]]; then
    read -r -p "AGENT_KEY (shared secret from server .env): " AGENT_KEY
fi
if [[ -z "${SERVER_URL:-}" ]]; then
    read -r -p "SERVER_URL (e.g. https://greyline.example.com): " SERVER_URL
fi
if [[ -z "$AGENT_KEY" || -z "$SERVER_URL" ]]; then
    echo "ERROR: AGENT_KEY and SERVER_URL are required" >&2
    exit 1
fi

CLIENT_ID="${CLIENT_ID:-c-$(uuidgen | tr '[:upper:]' '[:lower:]' | cut -c1-8)}"
CLIENT_NAME="${CLIENT_NAME:-$(scutil --get ComputerName 2>/dev/null || hostname -s)}"

echo
echo "Install summary:"
echo "  INSTALL_DIR : $INSTALL_DIR"
echo "  CLIENT_ID   : $CLIENT_ID"
echo "  CLIENT_NAME : $CLIENT_NAME"
echo "  SERVER_URL  : $SERVER_URL"
echo "  AGENT_KEY   : ${AGENT_KEY:0:6}…(redacted)"
echo

# ── Stop any existing instance ───────────────────────────────────────────────

if launchctl print "system/$LABEL" >/dev/null 2>&1; then
    echo "[step] unloading existing daemon"
    launchctl bootout "system/$LABEL" 2>/dev/null || true
fi

# ── Install files ────────────────────────────────────────────────────────────

echo "[step] installing files to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
rm -rf "$INSTALL_DIR/GreylineAgent.app"
cp -R "$SCRIPT_DIR/GreylineAgent.app" "$INSTALL_DIR/"

# Strip xattrs (esp. com.apple.fileprovider.fpfs#P on bundles built inside
# iCloud Drive) and re-sign ad-hoc — otherwise launchd bootstrap fails with
# "Input/output error" because it refuses to exec a file-provider-managed binary.
xattr -cr "$INSTALL_DIR/GreylineAgent.app"
codesign --force --deep --sign - "$INSTALL_DIR/GreylineAgent.app"

cat > "$INSTALL_DIR/.env" <<EOF
CLIENT_ID=$CLIENT_ID
CLIENT_NAME=$CLIENT_NAME
SERVER_URL=$SERVER_URL
AGENT_KEY=$AGENT_KEY
EOF

chmod 600 "$INSTALL_DIR/.env"
chown -R root:wheel "$INSTALL_DIR"

# ── Install launchd daemon ───────────────────────────────────────────────────

echo "[step] installing launchd plist to $PLIST_DST"
cp "$SCRIPT_DIR/com.greyline.agent.plist" "$PLIST_DST"
chown root:wheel "$PLIST_DST"
chmod 644 "$PLIST_DST"

touch "$LOG_PATH"
chown root:wheel "$LOG_PATH"
chmod 640 "$LOG_PATH"

echo "[step] loading daemon"
launchctl bootstrap system "$PLIST_DST"

sleep 2

# ── Verify ───────────────────────────────────────────────────────────────────

echo
echo "── verify ──"
if launchctl print "system/$LABEL" 2>/dev/null | grep -E "state =|pid =" | head -3; then
    echo
    echo "✅ Greyline Agent installed and running."
else
    echo "⚠️  daemon registered but no PID yet — check $LOG_PATH"
fi

echo
echo "── quick refs ──"
echo "  status : sudo launchctl print system/$LABEL"
echo "  log    : sudo tail -f $LOG_PATH"
echo "  stop   : sudo launchctl bootout system/$LABEL"
echo "  start  : sudo launchctl bootstrap system $PLIST_DST"
echo "  remove : sudo launchctl bootout system/$LABEL && sudo rm $PLIST_DST && sudo rm -rf $INSTALL_DIR"
