#!/bin/bash
set -e

BASE="$(cd "$(dirname "$0")" && pwd)"

echo "=== Greyline Monitor — Mac Setup ==="
echo ""

# ── Server + Dashboard ──────────────────────────────────────────────
echo "Installing server dependencies..."
cd "$BASE/server"
npm install

echo ""
echo "Installing dashboard dependencies..."
cd "$BASE/dashboard"
npm install

# ── Client Agent ────────────────────────────────────────────────────
echo ""
echo "Setting up client agent..."
cd "$BASE/client-agent"

# Check for Python 3
if ! command -v python3 &>/dev/null; then
    echo "ERROR: python3 is required. Install it via: brew install python3"
    exit 1
fi

python3 -m pip install -r requirements.txt --quiet

echo ""
echo "================================================"
echo "  All dependencies installed successfully!"
echo "================================================"
echo ""
echo "To start the app:"
echo "  1. Terminal 1 — server:     cd server && npm start"
echo "  2. Terminal 2 — dashboard:  cd dashboard && npm run dev"
echo "  3. On each client Mac:     cd client-agent && python3 agent.py"
echo ""
echo "To build a standalone Mac app (optional):"
echo "  cd client-agent"
echo "  pip install pyinstaller"
echo "  pyinstaller GreylineAgent.spec"
echo "  # Output: dist/GreylineAgent.app"
echo ""
echo "Before running the agent, copy .env.example to .env and configure:"
echo "  cd client-agent && cp .env.example .env"
echo ""
