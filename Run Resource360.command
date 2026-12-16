#!/bin/bash
# Double-click to start Resource360 (Postgres + backend + frontend) and open it in the browser.
# Close this window or press Ctrl+C to stop the backend and frontend.

ROOT="$(cd "$(dirname "$0")" && pwd)"
LOGDIR="${TMPDIR:-/tmp}/resource360-logs"
mkdir -p "$LOGDIR"

export PATH="$HOME/.local/node/bin:/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"

# 1. PostgreSQL (not needed when backend/.env says DB_BACKEND=mongo: the data is in MongoDB Atlas)
if grep -q '^DB_BACKEND=mongo' "$ROOT/backend/.env" 2>/dev/null; then
  echo "Database: MongoDB Atlas (DB_BACKEND=mongo) - skipping local PostgreSQL"
elif ! pg_isready -q -h localhost; then
  echo "Starting PostgreSQL..."
  PGDATA="$(ls -d "$HOME"/Library/Application\ Support/Postgres/var-* 2>/dev/null | tail -1)"
  pg_ctl -D "$PGDATA" -l "$LOGDIR/postgres.log" start >/dev/null
  for i in {1..20}; do pg_isready -q -h localhost && break; sleep 1; done
fi
grep -q '^DB_BACKEND=mongo' "$ROOT/backend/.env" 2>/dev/null || pg_isready -h localhost || { echo "PostgreSQL failed to start. See $LOGDIR/postgres.log"; read -n 1 -s -r -p "Press any key to close"; exit 1; }

# 2. Backend
cd "$ROOT/backend"
PY=".venv-mac/bin"; [ -x "$PY/uvicorn" ] || PY=".venv/bin"
if ! lsof -ti :8000 >/dev/null; then
  echo "Starting backend on :8000..."
  "$PY/uvicorn" app.main:app --port 8000 >"$LOGDIR/backend.log" 2>&1 &
  BACK_PID=$!
fi

# 3. Frontend
cd "$ROOT/frontend"
if ! lsof -ti :5173 >/dev/null; then
  echo "Starting frontend on :5173..."
  npm run dev >"$LOGDIR/frontend.log" 2>&1 &
  FRONT_PID=$!
fi

cleanup() {
  echo; echo "Stopping Resource360..."
  [ -n "$BACK_PID" ] && kill "$BACK_PID" 2>/dev/null
  [ -n "$FRONT_PID" ] && pkill -P "$FRONT_PID" 2>/dev/null; [ -n "$FRONT_PID" ] && kill "$FRONT_PID" 2>/dev/null
  exit 0
}
trap cleanup INT TERM HUP

# 4. Wait until ready, then open browser
for i in {1..30}; do
  curl -s -o /dev/null localhost:8000/docs && curl -s -o /dev/null localhost:5173 && break
  sleep 1
done
open http://localhost:5173

echo
echo "Resource360 is running at http://localhost:5173  (API docs: http://localhost:8000/docs)"
echo "Logs: $LOGDIR"
echo "Press Ctrl+C or close this window to stop."
wait
