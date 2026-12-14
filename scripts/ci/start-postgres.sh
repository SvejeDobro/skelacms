#!/usr/bin/env bash
#
# Starts the PostgreSQL of CI in a container, for a job that cannot use a
# service container of the workflow: the image is pinned in one place,
# .github/postgres/Dockerfile, which Dependabot updates.
#
#   ./scripts/ci/start-postgres.sh
#
# The names are the ones scripts/setup-dev.sh gives a development machine:
# the superuser "skelacms" with the password "skelacms", the database
# "skelacms_test", on 127.0.0.1:5432. So
#   DATABASE_URL=postgres://skelacms:skelacms@localhost:5432/skelacms_test
# Waits until the server answers, at most 30 seconds.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
readonly REPO_ROOT
readonly CONTAINER='skelacms-ci-postgres'
readonly WAIT_SECONDS='30'

IMAGE="$(awk '$1 == "FROM" { print $2; exit }' "$REPO_ROOT/.github/postgres/Dockerfile")"
readonly IMAGE
if [[ ! "$IMAGE" =~ ^postgres:[0-9]+@sha256:[0-9a-f]{64}$ ]]; then
  printf 'The image in .github/postgres/Dockerfile is not pinned to a digest: %s\n' "$IMAGE" >&2
  exit 1
fi

docker run --detach --name "$CONTAINER" --publish 127.0.0.1:5432:5432 \
  --env POSTGRES_USER=skelacms --env POSTGRES_PASSWORD=skelacms --env POSTGRES_DB=skelacms_test \
  "$IMAGE" >/dev/null

for _ in $(seq "$WAIT_SECONDS"); do
  if docker exec "$CONTAINER" pg_isready --quiet --host 127.0.0.1 --username skelacms --dbname skelacms_test; then
    printf 'PostgreSQL is ready on 127.0.0.1:5432.\n'
    exit 0
  fi
  sleep 1
done
printf 'PostgreSQL was not ready after %s seconds. Its log:\n' "$WAIT_SECONDS" >&2
docker logs "$CONTAINER" >&2 || true
exit 1
