#!/usr/bin/env bash
#
# Starts a second PostgreSQL for the TLS tests, with a certificate made for
# this run (plan repository, ADR 0104). For CI; it also runs on a
# development machine that has Docker.
#
#   ./scripts/ci/postgres-with-tls.sh <directory for the certificates>
#
# The image is the one pinned in .github/postgres/Dockerfile. The server
# listens on 127.0.0.1:5433 with the same names as the other test database.
# In GitHub Actions the two variables the tests read are written to
# GITHUB_ENV; elsewhere they are printed.

set -euo pipefail

if [[ "$#" -ne 1 ]]; then
  printf 'Usage: %s <directory for the certificates>\n' "$0" >&2
  exit 2
fi

readonly NAME='skelacms-postgres-tls'
readonly PORT='5433'
readonly WAIT_SECONDS='30'
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
readonly REPO_ROOT
DIR="$(mkdir -p "$1" && cd "$1" && pwd -P)"
readonly DIR

IMAGE="$(awk '$1 == "FROM" { print $2; exit }' "$REPO_ROOT/.github/postgres/Dockerfile")"
readonly IMAGE
if [[ ! "$IMAGE" =~ ^postgres:[0-9]+@sha256:[0-9a-f]{64}$ ]]; then
  printf 'The image in .github/postgres/Dockerfile is not pinned to a digest: %s\n' "$IMAGE" >&2
  exit 1
fi

"$REPO_ROOT/scripts/tls/make-test-certificate.sh" "$DIR" 1

# PostgreSQL refuses a key that its own user does not own or that others can
# read, and a mounted file keeps the owner it has outside. So the container
# copies the two files before the server starts.
docker run --detach --name "$NAME" \
  --publish "127.0.0.1:$PORT:5432" \
  --env POSTGRES_USER=skelacms \
  --env POSTGRES_PASSWORD=skelacms \
  --env POSTGRES_DB=skelacms_test \
  --volume "$DIR:/certificates:ro" \
  "$IMAGE" \
  sh -c 'install -d -o postgres -g postgres -m 0700 /tls \
    && install -o postgres -g postgres -m 0600 /certificates/server.key /tls/server.key \
    && install -o postgres -g postgres -m 0644 /certificates/server.pem /tls/server.pem \
    && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tls/server.pem -c ssl_key_file=/tls/server.key' \
  >/dev/null

# Over TCP: during its first start the image runs a server on the socket
# only, which is not the one the tests reach.
ready=''
for _ in $(seq "$WAIT_SECONDS"); do
  if docker exec "$NAME" pg_isready --quiet --host 127.0.0.1 --username skelacms --dbname skelacms_test; then
    ready='yes'
    break
  fi
  sleep 1
done
if [[ -z "$ready" ]]; then
  printf 'PostgreSQL with TLS was not ready after %s seconds. The log of the container:\n' "$WAIT_SECONDS" >&2
  docker logs "$NAME" >&2 || true
  exit 1
fi

readonly URL="postgres://skelacms:skelacms@localhost:$PORT/skelacms_test"
if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    printf 'DATABASE_TLS_URL=%s\n' "$URL"
    printf 'DATABASE_TLS_CA_FILE=%s\n' "$DIR/ca.pem"
  } >>"$GITHUB_ENV"
fi
printf 'PostgreSQL with TLS is ready.\n  DATABASE_TLS_URL=%s\n  DATABASE_TLS_CA_FILE=%s\n' "$URL" "$DIR/ca.pem"
