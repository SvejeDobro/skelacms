#!/usr/bin/env bash
#
# Runs the admin on this machine, on a development database of its own, for
# looking at it in a browser.
#
#   pnpm dev:admin          (or ./scripts/dev-admin.sh, from anywhere)
#
# What it does, each step only when it is not already done:
#   1. builds the admin from the code that is checked out;
#   2. prepares the database "skelacms_dev" as an operator would: a user
#      that deploys, the bootstrap, two users that log in (the server and
#      the delivery API, each a member of its one role), the migrations of
#      the test project;
#   3. starts the server in development mode on 127.0.0.1:3000, in the test
#      project (packages/core/src/testing), as those two users;
#   4. writes ten articles through the admin API when the collection is
#      empty, three of them published;
#   5. stays in the foreground with the log of the server. Ctrl-C stops it.
#
# The database of the tests (DATABASE_URL in .env.local) is not touched. Its
# superuser is used once, for what only a superuser of the cluster can do:
# to make the user that deploys and the database. Everything after that is
# done as the users of the development database.
#
# The names and passwords here are not secrets: the database holds examples
# and the cluster listens on this machine only. To start again from nothing:
#
#   pnpm dev:admin --reset
#
# From Windows, with the repository in WSL: open http://localhost:3000/admin
# in the browser. WSL forwards the port of this machine to Windows.

set -euo pipefail

RESET=''
for argument in "$@"; do
  case "$argument" in
    --reset) RESET='yes' ;;
    *)
      printf 'Unknown option: %s\nUsage: %s [--reset]\n' "$argument" "$0" >&2
      exit 2
      ;;
  esac
done
readonly RESET

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly REPO_ROOT
readonly PROJECT="$REPO_ROOT/packages/core/src/testing"
readonly CLI="$REPO_ROOT/packages/cli/src/bin.ts"
readonly SERVER="$REPO_ROOT/packages/server/src/bin.ts"
readonly ENV_FILE="$REPO_ROOT/.env.local"

# Not "skelatest_...": the tests remove every database and role of that name.
readonly NAME='skelacms_dev'
readonly PASSWORD='skelacms-dev'
readonly PORT='3000'
readonly BASE="http://127.0.0.1:$PORT"
readonly WAIT_SECONDS='30'

step() { printf '\n==> %s\n' "$1"; }
info() { printf '    %s\n' "$1"; }
fail() {
  printf '\nStopped: %s\n' "$1" >&2
  exit 1
}

# --- Before anything is changed ------------------------------------------------

for tool in psql curl node pnpm; do
  if ! command -v "$tool" >/dev/null; then
    fail "\"$tool\" is not installed. Run ./scripts/setup-dev.sh first."
  fi
done

if curl --silent --output /dev/null --max-time 2 "$BASE/health"; then
  fail "Something already answers on $BASE. If it is this script in another terminal, stop it there with Ctrl-C."
fi

# The superuser of the local cluster, as scripts/setup-dev.sh wrote it. The
# file is read for this one line and is not run.
SUPERUSER_URL="$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" 2>/dev/null | head -n 1)"
if [[ -z "$SUPERUSER_URL" ]]; then
  fail "DATABASE_URL is not in $ENV_FILE. Run ./scripts/setup-dev.sh first."
fi
HOST_AND_PORT="$(printf '%s' "$SUPERUSER_URL" | sed -E 's|^[a-z]+://[^@]*@([^/?]+).*$|\1|')"
if [[ ! "$HOST_AND_PORT" =~ ^(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]; then
  fail "DATABASE_URL in $ENV_FILE names the host \"$HOST_AND_PORT\". This script works on a PostgreSQL of this machine only."
fi
readonly SUPERUSER_URL HOST_AND_PORT

url_of() {
  printf 'postgres://%s:%s@%s/%s' "$1" "$PASSWORD" "$HOST_AND_PORT" "$NAME"
}
# Prints what the statement returns, without decoration.
as_superuser() {
  psql "$SUPERUSER_URL" --quiet --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --command 'set client_min_messages = warning' --command "$1"
}
as_deploy_user() {
  psql "$(url_of "${NAME}_deploy")" --quiet --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 \
    --command 'set client_min_messages = warning' --command "$1"
}

if ! as_superuser 'select 1' >/dev/null 2>&1; then
  fail "Cannot connect to PostgreSQL at $HOST_AND_PORT. After a restart of WSL without systemd: sudo pg_ctlcluster 18 main start"
fi

# --- The admin ------------------------------------------------------------------

step 'The admin'
(cd "$REPO_ROOT" && pnpm --silent build)
info 'Built from the code that is checked out'

# --- The database ---------------------------------------------------------------

step "The database $NAME"

if [[ -n "$RESET" ]]; then
  as_superuser "drop database if exists $NAME with (force)" >/dev/null
  for role in server api admin delivery owner deploy; do
    as_superuser "drop role if exists ${NAME}_$role" >/dev/null
  done
  info 'Removed (--reset)'
fi

# The user that deploys: owns the database, may create roles, is no superuser.
if [[ "$(as_superuser "select 1 from pg_roles where rolname = '${NAME}_deploy'")" != '1' ]]; then
  as_superuser "create role ${NAME}_deploy login createrole password '$PASSWORD'" >/dev/null
  info "Created the user ${NAME}_deploy"
fi
if [[ "$(as_superuser "select 1 from pg_database where datname = '$NAME'")" != '1' ]]; then
  as_superuser "create database $NAME owner ${NAME}_deploy" >/dev/null
  info "Created the database $NAME"
fi

DATABASE_OWNER_URL="$(url_of "${NAME}_deploy")" node "$CLI" db bootstrap | head -n 1 | sed 's/^/    /'

# The two users of the server. In an installation the operator makes them,
# and no tool of ours handles a password; this script is that operator.
# login_user <suffix> <the role it is a member of>
login_user() {
  if [[ "$(as_deploy_user "select 1 from pg_roles where rolname = '${NAME}_$1'")" != '1' ]]; then
    as_deploy_user "create role ${NAME}_$1 login password '$PASSWORD'" >/dev/null
    as_deploy_user "grant ${NAME}_$2 to ${NAME}_$1 with inherit true" >/dev/null
    info "Created the user ${NAME}_$1, a member of ${NAME}_$2"
  else
    info "The user ${NAME}_$1 exists"
  fi
}
login_user server admin
login_user api delivery

DATABASE_OWNER_URL="$(url_of "${NAME}_deploy")" node "$CLI" db migrate --config "$PROJECT/skelacms.config.ts" | sed 's/^/    /'

# --- The server -----------------------------------------------------------------

step "The server on $BASE"

SERVER_PID=''
stop_server() {
  if [[ -n "$SERVER_PID" ]]; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=''
  fi
}
trap stop_server EXIT
trap 'exit 0' INT TERM

(
  cd "$PROJECT"
  # Only these variables: nothing of the terminal's environment reaches the
  # server. It does not migrate by itself, so it needs no user that deploys.
  exec env -i PATH="$PATH" HOME="$HOME" \
    SKELACMS_ENV=development \
    SKELACMS_PORT="$PORT" \
    SKELACMS_MIGRATE_ON_START=false \
    DATABASE_ADMIN_URL="$(url_of "${NAME}_server")" \
    DATABASE_DELIVERY_URL="$(url_of "${NAME}_api")" \
    node "$SERVER"
) &
SERVER_PID="$!"

started=''
for _ in $(seq "$WAIT_SECONDS"); do
  if curl --silent --fail --output /dev/null "$BASE/health"; then
    started='yes'
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [[ -z "$started" ]]; then
  fail 'The server did not start. Its log is above.'
fi

# --- Ten articles, when there are none --------------------------------------------

readonly ADMIN="$BASE/admin/api"

# Reads the answer of the admin API from its input. Prints the id of the one
# document in it, or how many documents a list holds.
id_of_answer() {
  node --eval 'let text = ""; process.stdin.on("data", (part) => (text += part)).on("end", () => console.log(JSON.parse(text).data.id));'
}
count_of_answer() {
  node --eval 'let text = ""; process.stdin.on("data", (part) => (text += part)).on("end", () => console.log(JSON.parse(text).data.length));'
}

# create <title> <status> <date> <body> <notes>: prints the id of the new document
create() {
  node --eval 'const [title, status, publishedOn, body, internalNotes] = process.argv.slice(1); console.log(JSON.stringify({ title, status, publishedOn, ...(body === "" ? {} : { body }), ...(internalNotes === "" ? {} : { internalNotes }) }));' "$@" |
    curl --silent --fail-with-body --request POST "$ADMIN/articles?locale=hr" \
      --header 'Content-Type: application/json' --data-binary @- |
    id_of_answer
}
publish() {
  curl --silent --fail-with-body --output /dev/null --request POST "$ADMIN/articles/$1/publish?locale=hr" \
    --header 'If-Match: "1"'
}

existing="$(curl --silent --fail-with-body --get "$ADMIN/articles" \
  --data-urlencode 'locale=hr' --data-urlencode 'limit=1' | count_of_answer)"
if [[ "$existing" == '0' ]]; then
  first="$(create 'Zeleni čaj iz Uji-ja' ready 2026-12-01 'Bere se u svibnju, prije prve kiše.' 'Provjeriti cijenu kod dobavljača.')"
  second="$(create 'Kako skuhati filter kavu' ready 2026-11-24 'Omjer je 60 grama na litru vode.' '')"
  third="$(create 'Šest čajeva za zimu' ready 2026-11-17 'Crni, zeleni, bijeli, oolong, pu-erh i jedan biljni.' '')"
  create 'Đumbir i limun' writing 2026-12-08 'Tekst još nije gotov.' 'Čeka fotografije.' >/dev/null
  create 'Mlinci za kavu: ručni ili električni' writing 2026-12-10 '' '' >/dev/null
  create 'Voda za čaj' writing 2026-12-12 'Tvrdoća vode mijenja okus više nego temperatura.' '' >/dev/null
  create 'Hladni napitak od kave' idea 2026-12-15 '' 'Za ljetni broj.' >/dev/null
  create 'Čaj od šipka' idea 2026-12-18 '' '' >/dev/null
  create 'Povijest kavana u Zagrebu' idea 2026-12-20 '' '' >/dev/null
  create 'Žličica, vaga ili osjećaj' idea 2026-12-22 '' '' >/dev/null
  publish "$first"
  publish "$second"
  publish "$third"
  info 'Wrote ten articles and published three'
else
  info 'The collection already has articles; none were written'
fi

step 'Ready'
info "The admin:        $BASE/admin"
info "From Windows:     http://localhost:$PORT/admin"
info "The delivery API: $BASE/api/articles?locale=hr"
info 'The log of the server follows. Ctrl-C stops it.'
printf '\n'

wait "$SERVER_PID" || true
SERVER_PID=''
