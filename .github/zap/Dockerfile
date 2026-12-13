# The image of OWASP ZAP that scans the running server, pinned to a digest.
#
# Nothing is built from this file. It exists so that Dependabot, which reads
# Dockerfiles, proposes the next digest. scripts/ci/zap-scan.sh reads the
# image from here, and scripts/lint/pinned-images.test.ts checks that it is
# named nowhere else.
FROM ghcr.io/zaproxy/zaproxy:stable@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c
