#!/usr/bin/env bash
#
# Holds scripts/dev-admin.sh to what it says, so that it does not rot when
# the output of the CLI or the admin API changes. For CI only: it drops the
# development database, which on a developer's machine holds their examples.
#
#   ./scripts/ci/try-dev-admin.sh
#
# Runs "pnpm dev:admin --reset", then "pnpm dev:admin" again. Each time it
# waits for /health, asks for the admin, for the page of a collection and
# for the list of articles, stops the command the way a terminal does, and
# checks that no server is left. The second run must find everything done.
#
# Needs what the command needs: DATABASE_URL in .env.local, naming a
# superuser of a PostgreSQL on this machine.

set -euo pipefail

if [[ "${CI:-}" != 'true' ]]; then
  printf 'This script is for CI: it drops the development database. To look at the admin, run "pnpm dev:admin".\n' >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
readonly REPO_ROOT
readonly BASE='http://127.0.0.1:3000'
readonly WAIT_SECONDS='120'
LOG="$(mktemp)"
readonly LOG

GROUP=''
stop_command() {
  if [[ -n "$GROUP" ]]; then
    # The whole group, as Ctrl-C in a terminal reaches the command, the script
    # and the server at once. SIGTERM: a background command of a script
    # ignores SIGINT.
    kill -TERM -- "-$GROUP" 2>/dev/null || true
    GROUP=''
  fi
}
trap stop_command EXIT

fail() {
  printf '\n%s\nThe output of the command:\n' "$1" >&2
  cat "$LOG" >&2
  exit 1
}

# status_of <path>: the status of a GET
status_of() {
  curl --silent --output /dev/null --max-time 5 --write-out '%{http_code}' "$BASE$1" || true
}

# try <what the log must say> [<option>]
try() {
  local expected="$1"
  shift
  : >"$LOG"
  (cd "$REPO_ROOT" && exec setsid pnpm dev:admin "$@") >"$LOG" 2>&1 &
  GROUP="$!"

  local ready=''
  for _ in $(seq "$WAIT_SECONDS"); do
    if grep --quiet --fixed-strings '==> Ready' "$LOG"; then
      ready='yes'
      break
    fi
    if ! kill -0 "$GROUP" 2>/dev/null; then break; fi
    sleep 1
  done
  if [[ -z "$ready" ]]; then fail "The command was not ready after $WAIT_SECONDS seconds."; fi

  local path status
  for path in /health /admin /admin/collections/articles; do
    status="$(status_of "$path")"
    if [[ "$status" != '200' ]]; then fail "GET $path answered $status, not 200."; fi
  done

  local documents
  documents="$(curl --silent --fail-with-body --get "$BASE/admin/api/articles" \
    --data-urlencode 'locale=hr' --data-urlencode 'limit=100' |
    node --eval 'let text = ""; process.stdin.on("data", (part) => (text += part)).on("end", () => { const all = JSON.parse(text).data; console.log(String(all.length) + " " + String(all.filter((one) => one._status === "published").length)); });')"
  if [[ "$documents" != '10 3' ]]; then fail "The list holds \"$documents\" (documents, published), not \"10 3\"."; fi

  if ! grep --quiet --fixed-strings "$expected" "$LOG"; then fail "The command did not say: $expected"; fi
  if grep --quiet '"level":"\(warn\|error\)"' "$LOG"; then fail 'The server logged a warning or an error.'; fi

  stop_command
  local stopped=''
  for _ in $(seq 15); do
    if [[ "$(status_of /health)" == '000' ]] && ! pgrep --full 'packages/server/src/bin\.ts' >/dev/null; then
      stopped='yes'
      break
    fi
    sleep 1
  done
  if [[ -z "$stopped" ]]; then fail 'The server still runs after the command was stopped.'; fi
  printf 'pnpm dev:admin %s: ready, three pages answered 200, ten articles with three published, stopped cleanly.\n' "$*"
}

try 'Wrote ten articles and published three' --reset
try 'The collection already has articles; none were written'
