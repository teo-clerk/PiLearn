#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# PiLearn — one-command solo daily practice launcher.
#
#   ./tools/practise.sh                 start (or reuse) frontend on :4200;
#                                       reuses Docker backend if already running,
#                                       skips OMR worker by default
#   ./tools/practise.sh --with-backend  also bring up Postgres/MinIO/Redis/backend
#                                       (still skips the 6 GB OMR worker)
#   ./tools/practise.sh --stop          stop the local frontend server
#   ./tools/practise.sh --help
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

LOG_DIR="$REPO_ROOT/.dev/logs"
PID_DIR="$REPO_ROOT/.dev/pids"
FRONTEND_PORT="${FRONTEND_PORT:-4200}"
BACKEND_PORT="${BACKEND_PORT:-8080}"
PIDFILE="$PID_DIR/frontend.pid"
LOGFILE="$LOG_DIR/frontend.log"

WITH_BACKEND=0
STOP_ONLY=0

bold()  { printf '\033[1m%s\033[0m\n' "$*"; }
info()  { printf '  \033[36m•\033[0m %s\n' "$*"; }
ok()    { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn()  { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()   { printf '\n\033[31m✗ %s\033[0m\n\n' "$*" >&2; exit 1; }

usage() { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-backend) WITH_BACKEND=1 ;;
    --stop)         STOP_ONLY=1 ;;
    -h|--help)      usage ;;
    *)              die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

pid_is_our_frontend() {
  local pid="$1"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null || return 1
  local cmdline cwd
  cmdline="$(ps -o args= -p "$pid" 2>/dev/null || true)"
  cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  [[ "$cwd" == "$REPO_ROOT/frontend" || "$cmdline" == *"ng serve"* ]]
}

stop_frontend() {
  if [[ -f "$PIDFILE" ]]; then
    local pid
    pid="$(cat "$PIDFILE" 2>/dev/null || true)"
    if pid_is_our_frontend "$pid"; then
      kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
      rm -f "$PIDFILE"
      ok "Stopped PiLearn frontend (pid $pid)"
      return 0
    fi
    rm -f "$PIDFILE"
  fi
  info "No tracked PiLearn frontend process running."
}

if [[ $STOP_ONLY -eq 1 ]]; then
  stop_frontend
  exit 0
fi

# ── 1. Find a Node.js version compatible with Angular 21 (>=20.19 or >=22.12) ─
node_is_supported() {
  local bin="$1"
  [[ -x "$bin" ]] || return 1
  local ver major minor
  ver="$("$bin" -v 2>/dev/null | sed 's/^v//')" || return 1
  major="${ver%%.*}"
  minor="${ver#*.}"; minor="${minor%%.*}"
  [[ "$major" -gt 22 ]] && return 0
  [[ "$major" -eq 22 && "$minor" -ge 12 ]] && return 0
  [[ "$major" -eq 20 && "$minor" -ge 19 ]] && return 0
  return 1
}

NODE_BIN=""
for candidate in \
  "$(command -v node 2>/dev/null || true)" \
  /usr/bin/node \
  /usr/local/bin/node \
  "$HOME"/.local/share/mise/installs/node/latest/bin/node \
  "$HOME"/.local/share/mise/installs/node/*/bin/node
do
  [[ -n "$candidate" ]] || continue
  if node_is_supported "$candidate"; then
    NODE_BIN="$candidate"
    break
  fi
done

if [[ -z "$NODE_BIN" ]]; then
  die "Angular 21 requires Node.js >=20.19 or >=22.12 (found $(node -v 2>/dev/null || echo none)).
  Install Node 22.12+ or 24+ (e.g. mise use -g node@lts) and re-run."
fi

NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:$PATH"

bold "PiLearn — Solo Practice Launcher"
ok "Using Node $("$NODE_BIN" -v) ($NODE_BIN)"

# ── 2. Check / optionally reuse Docker backend (skip OMR worker by default) ──
backend_up() {
  curl -sf -o /dev/null "http://localhost:${BACKEND_PORT}/swagger-ui.html" 2>/dev/null
}

if backend_up; then
  ok "Reusing already-running backend on http://localhost:${BACKEND_PORT} (PDF upload & library ready)"
elif [[ $WITH_BACKEND -eq 1 ]]; then
  info "Starting local backend stack without OMR worker…"
  "$REPO_ROOT/tools/dev-up.sh" --infra-only --no-worker
  docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile backend up -d --wait backend \
    || die "Backend container did not become healthy. Check: docker compose logs --tail=50 backend"
  ok "Backend container healthy on http://localhost:${BACKEND_PORT}"
else
  info "Running standalone local starter path (no backend or OMR worker needed)"
fi

# ── 3. Start or reuse frontend on :4200 ──────────────────────────────────────
frontend_up() {
  curl -sf -o /dev/null "http://localhost:${FRONTEND_PORT}/" 2>/dev/null
}

if frontend_up; then
  ok "Frontend is already running on http://localhost:${FRONTEND_PORT}"
else
  if [[ ! -d "$REPO_ROOT/frontend/node_modules" ]]; then
    die "frontend/node_modules is missing. Install dependencies once with:
    cd frontend && npm ci"
  fi

  mkdir -p "$LOG_DIR" "$PID_DIR"

  # Clear stale PID file if previous run exited.
  if [[ -f "$PIDFILE" ]] && ! kill -0 "$(cat "$PIDFILE" 2>/dev/null || echo 0)" 2>/dev/null; then
    rm -f "$PIDFILE"
  fi

  info "Starting Angular dev server on :${FRONTEND_PORT} (logs → .dev/logs/frontend.log)…"
  if command -v setsid >/dev/null 2>&1; then
    (
      cd "$REPO_ROOT/frontend"
      exec setsid env BASE_PATH="http://localhost:${BACKEND_PORT}" \
        npx ng serve --proxy-config proxy.conf.json --port "$FRONTEND_PORT"
    ) >"$LOGFILE" 2>&1 &
  else
    (
      cd "$REPO_ROOT/frontend"
      exec env BASE_PATH="http://localhost:${BACKEND_PORT}" \
        npx ng serve --proxy-config proxy.conf.json --port "$FRONTEND_PORT"
    ) >"$LOGFILE" 2>&1 &
  fi
  pid=$!
  echo "$pid" >"$PIDFILE"

  # Wait up to 60s for the dev server to serve HTTP 200.
  ready=0
  for _ in $(seq 1 60); do
    if ! kill -0 "$pid" 2>/dev/null; then
      printf '\n' >&2
      tail -n 25 "$LOGFILE" >&2 || true
      rm -f "$PIDFILE"
      die "Frontend exited before becoming ready. See .dev/logs/frontend.log"
    fi
    if frontend_up; then
      ready=1
      break
    fi
    sleep 1
  done

  if [[ $ready -ne 1 ]]; then
    tail -n 25 "$LOGFILE" >&2 || true
    die "Timed out waiting for http://localhost:${FRONTEND_PORT}. See .dev/logs/frontend.log"
  fi
  ok "Frontend ready (pid $pid)"
fi

cat <<EOF

$(bold "Ready to practise")

  URL       http://localhost:${FRONTEND_PORT}
  Path      Step 1: Find Middle C → Hot Cross Buns → Mary Had a Little Lamb
            → Au Clair de la Lune → Lightly Row → Ode to Joy → Graduation
  MIDI      Open in Chrome, Chromium, or Brave for USB MIDI hot-plug
            (QWERTY & touch work in every browser)

  Logs      tail -f .dev/logs/frontend.log
  Stop      ./tools/practise.sh --stop

EOF
