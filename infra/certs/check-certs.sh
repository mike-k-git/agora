#!/bin/sh
# Check the TLS certificate and its private key: both present, both valid, and
# the certificate made for that key. Changes nothing. Run before every start
# (dev and prod) and by `make init` after it creates a missing certificate.
#
# CERTS_DIR (default infra/certs) can be set, for the tests.
set -eu

CERTS_DIR=${CERTS_DIR:-infra/certs}
cert="$CERTS_DIR/cert.pem"
key="$CERTS_DIR/key.pem"

fail() { printf '\033[31m >> %s\033[0m\n' "$*" >&2; exit 1; }

command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to check the certificate."
[ -s "$cert" ] || fail "Missing certificate: $cert. Generate one with 'make certs'."
[ -s "$key" ] || fail "Missing private key: $key. Generate a new certificate with 'make certs'."
from_cert=$(openssl x509 -in "$cert" -noout -pubkey 2>/dev/null) \
  || fail "Invalid certificate: $cert. Generate one with 'make certs'."
from_key=$(openssl pkey -in "$key" -pubout 2>/dev/null) \
  || fail "Invalid private key: $key. Generate a new certificate with 'make certs'."
if [ -z "$from_cert" ] || [ "$from_cert" != "$from_key" ]; then
  fail "$cert was not made for $key; nginx would not start. Generate a new pair with 'make certs', or put back the matching file."
fi
