#!/usr/bin/env bash
# Bring up the full Greyline dev stack in dependency order. Idempotent —
# services already listening on their port are left alone. Each service's
# stdout/stderr lands in /tmp/<service>.log.
#
# Boot order:
#   redis        :6379  docker compose, chatbot dir
#   PSR          :8000  uvicorn (api.main:app)
#   fixit        :4001  uvicorn (greyline_fixit.main:app)
#   monitor      :3001  node index.js
#   dashboard    :5173  vite dev
#   chatbot      :3000  tsx watch src/index.ts
#   cloudflared  --     named tunnel "greyline-chatbot"
#
# Also runs `chflags -R nohidden` on the Python venvs because iCloud's
# Documents-sync re-flags them periodically and Python silently skips
# hidden .pth files. See Session 5 of the handoff for the full story.
#
# Usage:
#   ./scripts/boot-stack.sh                      # boot everything
#   SKIP_CLOUDFLARED=1 ./scripts/boot-stack.sh   # local-only, no public URL
#   SKIP_DASHBOARD=1   ./scripts/boot-stack.sh   # skip the Vite UI

set -euo pipefail

# ---- paths (override via env if your layout differs) ----
PROJECTS_ROOT="${PROJECTS_ROOT:-$HOME/Documents/Claude Code Projects}"
MONITOR_DIR="${MONITOR_DIR:-$PROJECTS_ROOT/Greyline Critical/greyline-monitor}"
CHATBOT_DIR="${CHATBOT_DIR:-$PROJECTS_ROOT/Greyline Critical/AI chatbot}"
PSR_DIR="${PSR_DIR:-$PROJECTS_ROOT/Private Software Replacement}"
FIXIT_DIR="${FIXIT_DIR:-$PROJECTS_ROOT/greyline-fixit}"
FIXIT_CORE_DIR="${FIXIT_CORE_DIR:-$PROJECTS_ROOT/fixit-core}"
CLOUDFLARED="${CLOUDFLARED:-$HOME/bin/cloudflared}"
TUNNEL_NAME="${TUNNEL_NAME:-greyline-chatbot}"

# ---- pretty output ----
say()  { printf '\033[1;36m[boot]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m   ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m   !!\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m   xx\033[0m %s\n' "$*" >&2; exit 1; }

port_in_use() { lsof -ti:"$1" >/dev/null 2>&1; }

# wait_for_port <port> <timeout_seconds> <label>
wait_for_port() {
  local port=$1 timeout=$2 label=$3 elapsed=0
  while ! port_in_use "$port"; do
    if (( elapsed >= timeout )); then
      fail "$label did not bind :$port within ${timeout}s"
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
}

# spawn <log_path> <working_dir> <cmd...>  — backgrounds a long-lived process,
# detached from this shell so it survives script exit + terminal close.
spawn() {
  local log=$1 wd=$2
  shift 2
  rm -f "$log"
  ( cd "$wd" && nohup "$@" > "$log" 2>&1 < /dev/null & disown ) >/dev/null 2>&1
}

# ---- 0. sanity ----
say "Checking project directories..."
for d in "$MONITOR_DIR" "$CHATBOT_DIR" "$PSR_DIR" "$FIXIT_DIR"; do
  [[ -d "$d" ]] || fail "Missing directory: $d"
done
ok "all 4 project directories present"

# ---- 1. iCloud chflag fix (Session 5 gotcha — recurs) ----
say "Prophylactic chflags -R nohidden on Python venvs..."
for venv in "$PSR_DIR/.venv" "$FIXIT_DIR/.venv" "$FIXIT_CORE_DIR/.venv"; do
  [[ -d "$venv" ]] && chflags -R nohidden "$venv" 2>/dev/null || true
done
ok "venvs un-flagged (silent if already clean)"

# ---- 2. Docker daemon ----
say "Checking Docker daemon..."
docker info >/dev/null 2>&1 || fail "Docker daemon is not running. Start Docker Desktop and retry."
ok "docker is running"

# ---- 3. Redis ----
say "Ensuring redis container..."
if port_in_use 6379; then
  ok "redis already on :6379"
else
  (cd "$CHATBOT_DIR" && docker compose up -d redis >/dev/null 2>&1) \
    || fail "docker compose up redis failed — see \`docker compose logs redis\`"
  wait_for_port 6379 15 "redis"
  ok "redis booted on :6379"
fi

# ---- 4. PSR ----
say "Ensuring PSR (identity + fixes)..."
if port_in_use 8000; then
  ok "PSR already on :8000"
else
  spawn /tmp/psr.log "$PSR_DIR" \
    "$PSR_DIR/.venv/bin/python" -m uvicorn api.main:app --port 8000 --host 127.0.0.1
  wait_for_port 8000 10 "PSR (see /tmp/psr.log)"
  ok "PSR booted on :8000"
fi

# ---- 5. greyline-fixit ----
say "Ensuring greyline-fixit (alert sidecar)..."
if port_in_use 4001; then
  ok "fixit already on :4001"
else
  spawn /tmp/fixit.log "$FIXIT_DIR" \
    "$FIXIT_DIR/.venv/bin/python" -m uvicorn greyline_fixit.main:app --port 4001 --host 127.0.0.1
  wait_for_port 4001 10 "fixit (see /tmp/fixit.log)"
  ok "fixit booted on :4001"
fi

# ---- 6. greyline-monitor server ----
say "Ensuring greyline-monitor server..."
if port_in_use 3001; then
  ok "monitor server already on :3001"
else
  spawn /tmp/greyline-server.log "$MONITOR_DIR/server" node index.js
  wait_for_port 3001 10 "monitor (see /tmp/greyline-server.log)"
  ok "monitor server booted on :3001"
fi

# ---- 7. dashboard (skippable) ----
if [[ "${SKIP_DASHBOARD:-0}" != "1" ]]; then
  say "Ensuring dashboard..."
  if port_in_use 5173; then
    ok "dashboard already on :5173"
  else
    spawn /tmp/greyline-dashboard.log "$MONITOR_DIR/dashboard" npm run dev
    wait_for_port 5173 30 "dashboard (see /tmp/greyline-dashboard.log)"
    ok "dashboard booted on :5173"
  fi
fi

# ---- 8. chatbot ----
say "Ensuring chatbot..."
if port_in_use 3000; then
  ok "chatbot already on :3000"
else
  spawn /tmp/chatbot.log "$CHATBOT_DIR" npm run dev
  wait_for_port 3000 20 "chatbot (see /tmp/chatbot.log)"
  ok "chatbot booted on :3000"
fi

# ---- 9. cloudflared (skippable) ----
if [[ "${SKIP_CLOUDFLARED:-0}" != "1" ]]; then
  say "Ensuring cloudflared tunnel ($TUNNEL_NAME)..."
  if pgrep -f "cloudflared tunnel run $TUNNEL_NAME" >/dev/null 2>&1; then
    ok "cloudflared tunnel already running"
  elif [[ -x "$CLOUDFLARED" ]]; then
    rm -f /tmp/cloudflared.log
    nohup "$CLOUDFLARED" tunnel run "$TUNNEL_NAME" > /tmp/cloudflared.log 2>&1 < /dev/null &
    disown
    sleep 6
    pgrep -f "cloudflared tunnel run $TUNNEL_NAME" >/dev/null 2>&1 \
      || fail "cloudflared did not stay running — see /tmp/cloudflared.log"
    ok "cloudflared tunnel launched"
  else
    warn "cloudflared not found at $CLOUDFLARED — skipping public URL (local-only)"
  fi
fi

# ---- 10. health checks ----
echo
say "Health checks:"
status=0
check() {
  local label=$1 url=$2 expect=$3
  local code
  code=$(curl -s -m 5 -o /dev/null -w "%{http_code}" "$url" 2>/dev/null || echo "000")
  if [[ "$code" == "$expect" ]]; then
    ok "$(printf '%-22s' "$label") -> $code"
  else
    warn "$(printf '%-22s' "$label") -> $code (expected $expect)"
    status=1
  fi
}
check "PSR /health"          "http://localhost:8000/health"      "200"
check "fixit /health"        "http://localhost:4001/health"      "200"
check "monitor /api/clients" "http://localhost:3001/api/clients" "401"
check "chatbot /health"      "http://localhost:3000/health"      "200"
[[ "${SKIP_DASHBOARD:-0}" != "1" ]] && check "dashboard /" "http://localhost:5173/" "200"

if docker exec greyline_redis redis-cli ping 2>/dev/null | grep -q PONG; then
  ok "$(printf '%-22s' 'redis PING')-> PONG"
else
  warn "redis PING failed"
  status=1
fi

if [[ "${SKIP_CLOUDFLARED:-0}" != "1" ]] \
   && pgrep -f "cloudflared tunnel run $TUNNEL_NAME" >/dev/null 2>&1; then
  check "public bot URL"      "https://bot.example.com/health" "200"
fi

echo
if (( status == 0 )); then
  printf '\033[1;32m[boot] stack is up — all green\033[0m\n'
else
  printf '\033[1;33m[boot] stack is up but some checks failed — see warnings above\033[0m\n'
  exit 1
fi
