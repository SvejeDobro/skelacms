#!/usr/bin/env bash
#
# Makes a certificate authority and a server certificate for "localhost",
# for the TLS tests (plan repository, ADR 0104). For tests only: the
# authority signs one certificate and its key is deleted afterwards.
#
#   ./scripts/tls/make-test-certificate.sh <directory> <days>
#
# Writes ca.pem, server.pem and server.key into the directory.
#
# The certificate names "localhost" and no address on purpose: a test
# connects to 127.0.0.1 to show that the name is checked.

set -euo pipefail

if [[ "$#" -ne 2 || ! "$2" =~ ^[1-9][0-9]*$ ]]; then
  printf 'Usage: %s <directory> <days>\n' "$0" >&2
  exit 2
fi
readonly DIR="$1"
readonly DAYS="$2"

umask 077
mkdir -p "$DIR"

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days "$DAYS" \
  -subj '/CN=skelacms test authority' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign' \
  -keyout "$DIR/ca.key" -out "$DIR/ca.pem" 2>/dev/null

openssl req -newkey rsa:2048 -nodes -sha256 \
  -subj '/CN=localhost' \
  -keyout "$DIR/server.key" -out "$DIR/server.csr" 2>/dev/null

openssl x509 -req -sha256 -days "$DAYS" \
  -in "$DIR/server.csr" -CA "$DIR/ca.pem" -CAkey "$DIR/ca.key" -CAcreateserial \
  -extfile <(printf 'subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n') \
  -out "$DIR/server.pem" 2>/dev/null

# The authority has signed what it will ever sign.
rm -f "$DIR/ca.key" "$DIR/ca.srl" "$DIR/server.csr"
chmod 0644 "$DIR/ca.pem" "$DIR/server.pem"
chmod 0600 "$DIR/server.key"
