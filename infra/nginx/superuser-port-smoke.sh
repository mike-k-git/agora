#!/bin/sh
# Checks the superuser's port of the prod nginx (nginx.prod.conf, port 9443):
# Docker publishes it on the loopback address only, its routes reach Core, and
# nothing else is served. Needs the prod stack with core-backend running.
# Usage: superuser-port-smoke.sh <base-url> [container], from the repo root.
set -eu

# Each request stops after 5 s without a connection and after 30 s in total (#245).
curl() {
  command curl --connect-timeout 5 --max-time 30 "$@"
}

[ $# -ge 1 ] || { echo "usage: $0 <base-url> [container]" >&2; exit 2; }
base_url=$1
container=${2:-agora-nginx-1}
ca_file=infra/certs/cert.pem
body=$(mktemp "${TMPDIR:-/tmp}/agora-superuser-port.XXXXXX")
trap 'rm -f "$body"' EXIT

fail() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }

# expect <status> <what> <curl args...>
expect() {
  want=$1 what=$2
  shift 2
  got=$(curl -sS --cacert "$ca_file" -o "$body" -w '%{http_code}' "$@") || got=000
  [ "$got" = "$want" ] || fail "$what: expected $want, got $got: $(cat "$body")"
  printf 'PASS  %s\n' "$what"
}

published=$(docker port "$container" 9443/tcp) || fail "docker port $container 9443/tcp failed"
[ "$published" = "127.0.0.1:9443" ] || fail "port 9443 must be published on 127.0.0.1 only, got: $published"
printf 'PASS  published on 127.0.0.1 only\n'

expect 401 "a wrong password reaches Core's login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"nobody@example.com","password":"not-the-password-1"}' \
  "$base_url/api/core/auth/login"
expect 401 "the request list needs a token" "$base_url/api/core/organization-requests"
expect 403 "the login takes POST only" "$base_url/api/core/auth/login"
expect 404 "other Core routes are not served" "$base_url/api/core/ready"
