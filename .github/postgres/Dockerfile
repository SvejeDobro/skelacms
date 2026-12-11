# The PostgreSQL image of the integration tests, pinned to a digest.
#
# Nothing is built from this file. It exists so that Dependabot, which reads
# Dockerfiles, proposes the next digest. The service container in
# .github/workflows/ci.yml names the same image, and
# scripts/lint/pinned-images.test.ts fails when the two differ;
# scripts/ci/postgres-with-tls.sh reads the image from here.
FROM postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328
