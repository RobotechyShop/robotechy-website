#!/bin/sh
set -e

if [ -n "${MERCHANT_NSEC:-}${NOSTR_CLIENT_KEY_FILE:-}${NOSTR_BUNKER_FILE:-}" ]; then
  echo "Refusing order credentials in the website container" >&2
  exit 1
fi
node /app/public-status.mjs

# Start the event archiver (public key only — never needs MERCHANT_NSEC). It
# backs up every event the shop key publishes to /data/backups and publishes
# dist/catalog-snapshot.json so the site never renders blank. It is
# non-critical, so unlike the services above, the supervisor RESTARTS it on
# exit (rate-limited) instead of taking the container down.
ARCHIVER_PID=""
ARCHIVER_STARTED_AT=0
start_archiver() {
  cd /app/order-service
  node archiver.js &
  ARCHIVER_PID=$!
  ARCHIVER_STARTED_AT=$(date +%s)
  cd /app
  echo "Event archiver started (PID: $ARCHIVER_PID)"
}
if [ -n "$MERCHANT_NPUB" ]; then
  start_archiver
else
  echo "Warning: MERCHANT_NPUB not set - event archiver / backups disabled"
fi

echo "Starting frontend on port 3000..."
serve -s dist -l 3000 &
SERVE_PID=$!

# A child that exited but hasn't been reaped yet (zombie, state Z) still
# passes `kill -0`, so check the /proc state too — otherwise the supervisor
# could briefly mistake a dead service for a live one. (The shell does reap
# children while blocked in `wait` below, so a zombie can't persist across
# iterations, but this closes the race window entirely.)
is_alive() {
  kill -0 "$1" 2>/dev/null || return 1
  # /proc/<pid>/stat is `pid (comm) state ...`; strip through the last `) `
  # to read the state field (comm itself may contain spaces or parens).
  state=$(awk '{ sub(/.*\) /, ""); print substr($0, 1, 1) }' "/proc/$1/stat" 2>/dev/null)
  [ "$state" != "Z" ]
}

# Forward docker stop / ctrl-c to the children, then exit cleanly. Every kill
# is `|| true`-guarded: under `set -e` a kill of an already-dead child would
# otherwise abort the trap before the clean `exit 0`.
shutdown() {
  echo "Shutting down..."
  if [ -n "$ARCHIVER_PID" ]; then kill "$ARCHIVER_PID" 2>/dev/null || true; fi
  kill "$SERVE_PID" 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT

while :; do
  node /app/public-status.mjs || echo "Status refresh failed" >&2
  if ! is_alive "$SERVE_PID"; then
    echo "Frontend exited - stopping container so Docker restarts it"
    wait "$SERVE_PID" 2>/dev/null || true # reap if zombie
    exit 1
  fi
  # Archiver died: restart it, but no more than once a minute.
  if [ -n "$ARCHIVER_PID" ] && ! is_alive "$ARCHIVER_PID"; then
    wait "$ARCHIVER_PID" 2>/dev/null || true # reap if zombie
    if [ $(( $(date +%s) - ARCHIVER_STARTED_AT )) -ge 60 ]; then
      echo "Event archiver exited - restarting it"
      start_archiver
    fi
  fi
  # Background sleep + wait keeps the TERM/INT trap responsive mid-interval.
  # (|| true: a trap-interrupted wait returns non-zero, which must not trip
  # set -e and kill PID 1.)
  sleep 5 &
  wait $! || true
done
