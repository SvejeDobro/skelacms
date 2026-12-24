#!/usr/bin/env bash
#
# Scans the running server with OWASP ZAP (plan repository, ADR 0049, 0099;
# CONTRIBUTING.md, "The scan of the running server"). For CI; it also runs
# on a development machine that has Docker.
#
#   ./scripts/ci/zap-scan.sh <working directory> [--without-zap]
#
# What it does, on a database of its own that is thrown away:
#   1. prepares the database as an operator would: bootstrap, two users
#      that log in, migrations;
#   2. starts the server in development and writes a few documents through
#      the admin API, two of them published, each with a private field;
#   3. scans the delivery API on the server in production mode: the real
#      headers, no admin API. REST from its OpenAPI document, then GraphQL
#      from its schema;
#   4. scans the admin API on the server in development mode, both again,
#      and the pages of the admin: ZAP follows the links of /admin and reads
#      what every page and file answers with, its headers above all;
#   5. reads each report: an alert of medium risk or higher fails, unless
#      .github/zap/exceptions.json accepts it.
#
# PostgreSQL is the image pinned in .github/postgres/Dockerfile, ZAP the one
# in .github/zap/Dockerfile. With SCAN_POSTGRES_URL, the connection string
# of a superuser of a PostgreSQL that already runs, no database container
# is started. --without-zap does everything but the two scans, to try the
# script where Docker is missing.
#
# The users and passwords here are for a database that lives for one run.

set -euo pipefail

if [[ "$#" -lt 1 || "$#" -gt 2 || ( "$#" -eq 2 && "$2" != '--without-zap' ) ]]; then
  printf 'Usage: %s <working directory> [--without-zap]\n' "$0" >&2
  exit 2
fi
WITH_ZAP='yes'
if [[ "$#" -eq 2 ]]; then WITH_ZAP=''; fi
readonly WITH_ZAP

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
readonly REPO_ROOT
DIR="$(mkdir -p "$1" && cd "$1" && pwd -P)"
readonly DIR
readonly PROJECT="$REPO_ROOT/packages/core/src/testing"
readonly CLI="$REPO_ROOT/packages/cli/src/bin.ts"
readonly SERVER="$REPO_ROOT/packages/server/src/bin.ts"
readonly EXCEPTIONS="$REPO_ROOT/.github/zap/exceptions.json"

readonly NAME='skelascan'
readonly PASSWORD='skelascan'
readonly POSTGRES_CONTAINER='skelacms-scan-postgres'
readonly ZAP_CONTAINER='skelacms-scan-zap'
readonly POSTGRES_PORT='5434'
readonly DELIVERY_PORT='3210'
readonly ADMIN_PORT='3211'
readonly WAIT_SECONDS='30'
# Each run of ZAP listens on a port of its own (-P of its scan scripts), so
# no run waits for, or meets, the port of the one before it.
readonly ZAP_PORT_DELIVERY='3221'
readonly ZAP_PORT_DELIVERY_GRAPHQL='3222'
readonly ZAP_PORT_ADMIN='3223'
readonly ZAP_PORT_ADMIN_GRAPHQL='3224'
readonly ZAP_PORT_PAGES='3225'
# In the private field of every document: it must be in no response of the
# delivery API, so in no report of its scan.
readonly SECRET='SCAN-SECRET-5b1e'

image_of() {
  awk '$1 == "FROM" { print $2; exit }' "$REPO_ROOT/.github/$1/Dockerfile"
}

SERVER_PID=''
stop_server() {
  if [[ -n "$SERVER_PID" ]]; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=''
  fi
}
cleanup() {
  stop_server
  if [[ -n "$WITH_ZAP" ]]; then
    # A run that was cut short leaves its container.
    docker ps --all --quiet --filter "name=^$ZAP_CONTAINER-" | xargs --no-run-if-empty docker rm --force >/dev/null 2>&1 || true
  fi
  if [[ -z "${SCAN_POSTGRES_URL:-}" ]]; then
    docker rm --force "$POSTGRES_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# --- The database -----------------------------------------------------------

if [[ -n "${SCAN_POSTGRES_URL:-}" ]]; then
  SUPERUSER_URL="$SCAN_POSTGRES_URL"
  HOST_AND_PORT="$(printf '%s' "$SUPERUSER_URL" | sed -E 's|^[a-z]+://[^@]*@([^/?]+).*$|\1|')"
else
  POSTGRES_IMAGE="$(image_of postgres)"
  if [[ ! "$POSTGRES_IMAGE" =~ ^postgres:[0-9]+@sha256:[0-9a-f]{64}$ ]]; then
    printf 'The image in .github/postgres/Dockerfile is not pinned to a digest: %s\n' "$POSTGRES_IMAGE" >&2
    exit 1
  fi
  docker rm --force "$POSTGRES_CONTAINER" >/dev/null 2>&1 || true
  docker run --detach --name "$POSTGRES_CONTAINER" \
    --publish "127.0.0.1:$POSTGRES_PORT:5432" \
    --env POSTGRES_USER=skelacms \
    --env POSTGRES_PASSWORD=skelacms \
    --env POSTGRES_DB=skelacms \
    "$POSTGRES_IMAGE" >/dev/null
  ready=''
  for _ in $(seq "$WAIT_SECONDS"); do
    if docker exec "$POSTGRES_CONTAINER" pg_isready --quiet --host 127.0.0.1 --username skelacms --dbname skelacms; then
      ready='yes'
      break
    fi
    sleep 1
  done
  if [[ -z "$ready" ]]; then
    printf 'PostgreSQL was not ready after %s seconds. Its log:\n' "$WAIT_SECONDS" >&2
    docker logs "$POSTGRES_CONTAINER" >&2 || true
    exit 1
  fi
  SUPERUSER_URL="postgres://skelacms:skelacms@127.0.0.1:$POSTGRES_PORT/skelacms"
  HOST_AND_PORT="127.0.0.1:$POSTGRES_PORT"
fi
readonly SUPERUSER_URL HOST_AND_PORT

url_of() {
  printf 'postgres://%s:%s@%s/%s' "$1" "$PASSWORD" "$HOST_AND_PORT" "$NAME"
}
as_superuser() {
  psql "$SUPERUSER_URL" --quiet --no-psqlrc --set ON_ERROR_STOP=1 \
    --command 'set client_min_messages = warning' --command "$1" >/dev/null
}
as_deploy_user() {
  psql "$(url_of "${NAME}_deploy")" --quiet --no-psqlrc --set ON_ERROR_STOP=1 --command "$1" >/dev/null
}

# What an earlier run on the same PostgreSQL left behind.
as_superuser "drop database if exists $NAME with (force)"
for role in server api admin delivery owner deploy; do
  as_superuser "drop role if exists ${NAME}_$role"
done

# The user that deploys: owns the database, may create roles, is no superuser.
as_superuser "create role ${NAME}_deploy login createrole password '$PASSWORD'"
as_superuser "create database $NAME owner ${NAME}_deploy"

DATABASE_OWNER_URL="$(url_of "${NAME}_deploy")" node "$CLI" db bootstrap
# The two users of the server, made by the operator and not by a tool of ours.
as_deploy_user "create role ${NAME}_server login password '$PASSWORD'"
as_deploy_user "grant ${NAME}_admin to ${NAME}_server with inherit true"
as_deploy_user "create role ${NAME}_api login password '$PASSWORD'"
as_deploy_user "grant ${NAME}_delivery to ${NAME}_api with inherit true"
DATABASE_OWNER_URL="$(url_of "${NAME}_deploy")" node "$CLI" db migrate --config "$PROJECT/skelacms.config.ts"

# --- The server ---------------------------------------------------------------

# start_server <development|production> <port> <log file>
start_server() {
  local environment="$1" port="$2" log="$3"
  (
    cd "$PROJECT"
    # Not the limit under test here: a scan sends far more than 600 requests
    # a minute from one address, and would be told 429 for nearly all of them.
    exec env -i PATH="$PATH" HOME="$HOME" \
      SKELACMS_ENV="$environment" \
      SKELACMS_PORT="$port" \
      SKELACMS_MIGRATE_ON_START=false \
      SKELACMS_DELIVERY_RATE_LIMIT=9999999 \
      DATABASE_ADMIN_URL="$(url_of "${NAME}_server")" \
      DATABASE_DELIVERY_URL="$(url_of "${NAME}_api")" \
      node "$SERVER"
  ) >"$log" 2>&1 &
  SERVER_PID="$!"
  for _ in $(seq "$WAIT_SECONDS"); do
    if curl --silent --fail --output /dev/null "http://127.0.0.1:$port/health"; then
      return 0
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
    sleep 1
  done
  printf 'The server did not start in %s mode. Its log:\n' "$environment" >&2
  cat "$log" >&2
  exit 1
}

# --- A few documents, through the admin API -----------------------------------

start_server development "$ADMIN_PORT" "$DIR/server-seed.log"
readonly ADMIN="http://127.0.0.1:$ADMIN_PORT/admin/api"

# create <slug> <title> <status>: prints the id of the new document
create() {
  curl --silent --fail-with-body --request POST "$ADMIN/articles" \
    --header 'Content-Type: application/json' \
    --data "{\"title\":\"$2\",\"slug\":\"$1\",\"status\":\"$3\",\"publishedOn\":\"2026-12-01\",\"internalNotes\":\"$SECRET\"}" |
    node --eval 'let text = ""; process.stdin.on("data", (part) => (text += part)).on("end", () => console.log(JSON.parse(text).data.id));'
}
publish() {
  curl --silent --fail-with-body --output /dev/null --request POST "$ADMIN/articles/$1/publish" \
    --header 'If-Match: "1"'
}
FIRST="$(create first-article 'First article' ready)"
SECOND="$(create second-article 'Second article' idea)"
create a-draft 'A draft' writing >/dev/null
publish "$FIRST"
publish "$SECOND"
stop_server
printf 'Wrote three documents and published two.\n'

# --- The two scans ------------------------------------------------------------

# ZAP downloads nothing: its add-ons are those of the image, which is
# pinned to a digest, and a newer rule comes with a newer digest, through
# Dependabot (CONTRIBUTING.md, "The scan of the running server").
#
# The option is -silent of ZAP itself (2.17.1 in the image): "ZAP will not
# make any unsolicited requests, including check for updates". The scan
# scripts of the image look for it among the options of -z: with it,
# zap-api-scan.py and zap-baseline.py leave out the -addonupdate and
# -addoninstall pscanrulesBeta that they otherwise start ZAP with.
readonly ZAP_SILENT='-silent'

# run_zap <name of the run> <port> <script of the image> <its options ...>
#
# One run of ZAP in a container, on a port of its own. The container is
# kept until the log of ZAP is copied out of it: the home directory of ZAP
# is the one of the image, which holds the scan policies, so it is not a
# directory of ours.
run_zap() {
  local name="$1" port="$2"
  shift 2
  port_is_free "$port"
  local container="$ZAP_CONTAINER-$name" status=0
  docker rm --force "$container" >/dev/null 2>&1 || true
  docker run --name "$container" --network host \
    --volume "$DIR:/zap/wrk:rw" \
    "$ZAP_IMAGE" \
    "$@" -P "$port" || status="$?"
  rm -f "$DIR/zap-$name.log"
  docker cp "$container:/home/zap/.ZAP/zap.log" "$DIR/zap-$name.log" >/dev/null 2>&1 || true
  docker rm --force "$container" >/dev/null 2>&1 || true
  if [[ "$status" -ne 0 ]]; then
    printf 'The run "%s" of ZAP ended with status %s.\n' "$name" "$status" >&2
    exit "$status"
  fi
  downloaded_nothing "$name" "$DIR/zap-$name.log"
}

# port_is_free <port>: nothing listens on the port of the next run. A port
# that is taken is waited for once, for a bounded time; the scan is never
# run again.
port_is_free() {
  local waited=0
  while (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; do
    if [[ "$waited" -ge "$WAIT_SECONDS" ]]; then
      printf 'Something listens on port %s, which a run of ZAP needs.\n' "$1" >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

# downloaded_nothing <name of the run> <log of ZAP>: ZAP installed or
# fetched no add-on. A log that is not there proves nothing, so it fails too.
downloaded_nothing() {
  if [[ ! -s "$2" ]]; then
    printf 'The run "%s" of ZAP left no log at %s, so nothing says what it downloaded.\n' "$1" "$2" >&2
    exit 1
  fi
  if grep --extended-regexp --ignore-case 'Downloading add-on|Add-on downloaded|Installing new addon|Add-on update check' "$2" >&2; then
    printf 'The run "%s" of ZAP downloaded or installed an add-on. Its add-ons are those of the image.\n' "$1" >&2
    exit 1
  fi
  printf 'The run "%s" of ZAP downloaded no add-on.\n' "$1"
}

# scan <delivery|admin> <port of ZAP>
scan() {
  local api="$1"
  if [[ -z "$WITH_ZAP" ]]; then
    printf 'Skipped the scan of the %s API (--without-zap).\n' "$api"
    return 0
  fi
  run_zap "$api" "$2" \
    zap-api-scan.py -z "$ZAP_SILENT" -t "openapi-$api.json" -f openapi \
    -J "report-$api.json" -r "report-$api.html" -I
}

# scan_pages <URL>: the pages of the admin. The spider of ZAP starts at the
# URL and follows what the page links to; the scan is passive, it reads the
# answers and attacks nothing. The admin is one page of HTML and its
# files, and what its script draws the spider does not see: this scan is
# about the headers and the files, the browser tests are about the rest.
scan_pages() {
  if [[ -z "$WITH_ZAP" ]]; then
    printf 'Skipped the scan of the pages of the admin (--without-zap).\n'
    return 0
  fi
  run_zap pages "$ZAP_PORT_PAGES" \
    zap-baseline.py -z "$ZAP_SILENT" -t "$1" -J report-admin-pages.json -r report-admin-pages.html -I
}

# How ZAP makes operations from the schema, said here and not left to its
# defaults: a POST with a JSON body, the arguments in variables, a depth
# within the limits of an operation (ADR 0122: depth 8), and only the
# arguments an operation requires. Why the last:
#   - with optional arguments and variables the generator of ZAP fails on
#     this schema ("JSON keys must be strings") and sends no operation;
#   - with optional arguments inline it writes every operator of the filter,
#     nested: one list query is 77 000 characters, over the body limit of
#     the delivery API (413) and far over the token limit.
# With variables an attack replaces the value of a variable and the
# operation still parses, so it reaches the resolver. The filter, the sort
# and the limit are attacked through REST, where they are the same checkQuery,
# and over GraphQL by packages/server/src/graphql-random-queries.integration.test.ts.
readonly GRAPHQL_OPTIONS='-config graphql.requestMethod=POST_JSON -config graphql.argsType=VARIABLES -config graphql.optionalArgs=false -config graphql.maxQueryDepth=5 -config graphql.lenientMaxQueryDepth=false'

# scan_graphql <delivery|admin> <URL of the GraphQL path> <port of ZAP>
#
# The scanner reads the schema from a file and makes operations from it,
# mutations too. It does not ask the server for the schema. The hook prints
# a sample of what it sent, and what ZAP logged while it made the operations.
scan_graphql() {
  local api="$1" url="$2"
  node "$REPO_ROOT/scripts/write-graphql-schema.ts" "$api" "$DIR/schema-$api.graphql"
  cp "$REPO_ROOT/scripts/zap/sample-requests.py" "$DIR/sample-requests.py"
  if [[ -z "$WITH_ZAP" ]]; then
    printf 'Skipped the scan of the GraphQL path of the %s API (--without-zap).\n' "$api"
    return 0
  fi
  run_zap "$api-graphql" "$3" \
    zap-api-scan.py -z "$ZAP_SILENT $GRAPHQL_OPTIONS" -t "$url" -f graphql \
    --schema "schema-$api.graphql" --hook=/zap/wrk/sample-requests.py \
    -J "report-$api-graphql.json" -r "report-$api-graphql.html" -I
}

# answers <log file>: what the server answered, by route and status. The log
# of the server holds no query string and no body, so neither does this.
answers() {
  printf 'What the server answered:\n'
  grep --only-matching --extended-regexp '"method":"[A-Z]+","route":"[^"]*","status":[0-9]+' "$1" |
    sed -E 's/"method":"([A-Z]+)","route":"([^"]*)","status":([0-9]+)/\3 \1 \2/' |
    sort | uniq --count | sed 's/^/  /' || true
}

# cursor_of <URL of the API>: a cursor of the list that the example values of
# the OpenAPI document ask for, so that a request of the scanner with a
# cursor is answered. Empty when the list has one page.
cursor_of() {
  curl --silent --fail-with-body --get "$1/articles" \
    --data-urlencode 'locale=hr' --data-urlencode 'fallback=true' \
    --data-urlencode 'filter={}' --data-urlencode 'sort=-_updatedAt' --data-urlencode 'limit=1' |
    node --eval 'let text = ""; process.stdin.on("data", (part) => (text += part)).on("end", () => console.log(JSON.parse(text).nextCursor ?? ""));'
}

# seen <log file> <route>: the server answered 200 on the route at least once
seen() {
  # One program reads the whole log: a pipe into a grep that stops at the
  # first match would end the first with a broken pipe, which pipefail reports.
  if ! awk -v route="\"route\":\"$2\"" 'index($0, route) && index($0, "\"status\":200") { found = 1 } END { exit !found }' "$1"; then
    printf 'The scan never got an answer from %s: it did not reach the API, so its report means nothing.\n' "$2" >&2
    exit 1
  fi
}

# generated <log file> <route>: the server answered 200 on the GraphQL path
# often enough that ZAP made operations from the schema. Its two requests
# that find out which engine answers are also 200, so one answer proves
# nothing: with the options that made the generator fail there were two,
# with the ones above 21 on the delivery API and 75 on the admin API. If a
# new image of ZAP stops making operations, the scan fails here.
readonly GENERATED_AT_LEAST='10'
generated() {
  local count
  count="$(awk -v route="\"route\":\"$2\"" 'index($0, route) && index($0, "\"status\":200") { count += 1 } END { print count + 0 }' "$1")"
  if [[ "$count" -lt "$GENERATED_AT_LEAST" ]]; then
    printf 'The server answered 200 on %s %s times, fewer than %s: ZAP made too few operations from the schema, or none, so its report means nothing.\n' \
      "$2" "$count" "$GENERATED_AT_LEAST" >&2
    exit 1
  fi
}

if [[ -n "$WITH_ZAP" ]]; then
  ZAP_IMAGE="$(image_of zap)"
  readonly ZAP_IMAGE
  if [[ ! "$ZAP_IMAGE" =~ ^ghcr\.io/zaproxy/zaproxy:stable@sha256:[0-9a-f]{64}$ ]]; then
    printf 'The image in .github/zap/Dockerfile is not pinned to a digest: %s\n' "$ZAP_IMAGE" >&2
    exit 1
  fi
  # The container of ZAP writes its reports as a user of its own.
  chmod 0777 "$DIR"
fi

# The delivery API, on the server as it runs in production.
start_server production "$DELIVERY_PORT" "$DIR/server-delivery.log"
readonly DELIVERY="http://127.0.0.1:$DELIVERY_PORT/api"
node "$REPO_ROOT/scripts/write-openapi.ts" delivery "$DELIVERY" "$DIR/openapi-delivery.json" "$FIRST" "$(cursor_of "$DELIVERY")"
if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:$DELIVERY_PORT/admin/api/articles")" != '404' ]]; then
  printf 'The server in production mode answers on the admin API.\n' >&2
  exit 1
fi
scan delivery "$ZAP_PORT_DELIVERY"
scan_graphql delivery "$DELIVERY/graphql" "$ZAP_PORT_DELIVERY_GRAPHQL"
stop_server
answers "$DIR/server-delivery.log"
seen "$DIR/server-delivery.log" '/api/articles'
if [[ -n "$WITH_ZAP" ]]; then
  seen "$DIR/server-delivery.log" '/api/articles/search'
  seen "$DIR/server-delivery.log" '/api/articles/:id'
  generated "$DIR/server-delivery.log" '/api/graphql'
  if grep --quiet --fixed-strings "$SECRET" "$DIR/report-delivery.json" "$DIR/report-delivery.html" \
    "$DIR/report-delivery-graphql.json" "$DIR/report-delivery-graphql.html"; then
    printf 'The report of the delivery API holds the value of a private field.\n' >&2
    exit 1
  fi
fi
if grep --quiet --fixed-strings "$SECRET" "$DIR/server-delivery.log"; then
  printf 'The log of the server holds the value of a private field.\n' >&2
  exit 1
fi

# The admin API, on the server in development: there is no login yet.
start_server development "$ADMIN_PORT" "$DIR/server-admin.log"
node "$REPO_ROOT/scripts/write-openapi.ts" admin "$ADMIN" "$DIR/openapi-admin.json" "$FIRST" "$(cursor_of "$ADMIN")"
scan admin "$ZAP_PORT_ADMIN"
scan_graphql admin "$ADMIN/graphql" "$ZAP_PORT_ADMIN_GRAPHQL"
scan_pages "http://127.0.0.1:$ADMIN_PORT/admin"
stop_server
answers "$DIR/server-admin.log"
seen "$DIR/server-admin.log" '/admin/api/articles'
if [[ -n "$WITH_ZAP" ]]; then
  generated "$DIR/server-admin.log" '/admin/api/graphql'
  seen "$DIR/server-admin.log" '/admin'
fi

# --- The verdict --------------------------------------------------------------

if [[ -z "$WITH_ZAP" ]]; then
  printf 'Everything but the scans ran.\n'
  exit 0
fi
failed=''
for api in delivery admin; do
  printf 'REST:\n'
  node "$REPO_ROOT/scripts/check-zap-report.ts" "$api" "$DIR/report-$api.json" "$EXCEPTIONS" || failed='yes'
  printf 'GraphQL:\n'
  node "$REPO_ROOT/scripts/check-zap-report.ts" "$api" "$DIR/report-$api-graphql.json" "$EXCEPTIONS" || failed='yes'
done
printf 'The pages of the admin:\n'
node "$REPO_ROOT/scripts/check-zap-report.ts" admin "$DIR/report-admin-pages.json" "$EXCEPTIONS" || failed='yes'
if [[ -n "$failed" ]]; then exit 1; fi
