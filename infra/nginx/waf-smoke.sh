#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 <passwords|leaks> <base-url> <run-id> [container]" >&2
  exit 2
}

fail() {
  local step_name="$1" status="$2" show="${3:-}"
  printf '%s %s\n' "$step_name" "$status"
  if [ "$show" = body ]; then
    cat "$tmp_body"
    echo
  fi
  local since=$((run_id - 60))
  docker logs --since "$since" "$container" 2>&1 | grep -o '"ruleId":"[0-9]*"' | sort | uniq -c || true
  exit 1
}

post() {
  local path="$1" body="$2" token="${3:-}"
  if [ -n "$token" ]; then
    curl --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H 'Content-Type: application/json' \
      -H "Authorization: Bearer $token" \
      -d "$body" "$base_url$path" || true
  else
    curl --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H 'Content-Type: application/json' \
      -d "$body" "$base_url$path" || true
  fi
}

cleanup() {
  if [ -n "$logged_in" ] && [ -z "$erased" ]; then
    post "/api/core/auth/account-erasure" "$(jq -nc --arg p "$password" '{password: $p}')" "$access_token" >/dev/null
  fi
  rm -f "$tmp_body"
}

passwords() {
  local values=("x' OR 1=1 --" "_CONF[path]=http://x" "<script>alert(1)</script>" "../../../etc/passwd" ";cat /etc/passwd" "<?php system('id'); ?>" "GET /x HTTP/1.1")
  for v in "${values[@]}"; do
    code=$(post "/api/core/auth/login" "$(jq -nc --arg e "nobody@example.com" --arg p "$sentinel$v" '{email: $e, password: $p}')")
    [ "$code" = 401 ] || fail "login $v" "$code" "body"
  done

  local token
  printf -v token '7--%039dA' 0

  code=$(post "/api/core/auth/account-erasure" "$(jq -nc --arg p "$token" '{password: $p}')")
  [ "$code" = 401 ] || fail "account-erasure $token" "$code" "body"

  code=$(post "/api/core/auth/refresh" "$(jq -nc --arg r "$token" '{refreshToken: $r}')")
  [ "$code" = 401 ] || fail "refresh $token" "$code" "body"

  code=$(post "/api/core/invites/claim" "$(jq -nc --arg t "$token" '{token: $t}')")
  [ "$code" = 401 ] || fail "claim $token" "$code" "body"

  code=$(post "/api/core/auth/register" "$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')")
  [ "$code" = 201 ] || fail "register" "$code" "body"

  code=$(post "/api/core/auth/login" "$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')")
  [ "$code" = 200 ] || fail "login" "$code" "body"
  access_token=$(jq -r '.accessToken' "$tmp_body")
  logged_in=1

  code=$(post "/api/core/auth/account-erasure" "$(jq -nc --arg p "$password" '{password: $p}')" "$access_token")
  [ "$code" = 204 ] || fail "account-erasure" "$code"
  erased=1
}

[ $# -ge 3 ] || usage

base_url="$2"
run_id="$3"
container=${4:-"agora-nginx-1"}
ca_file=${CURL_CA:-infra/certs/cert.pem}
sentinel="S${run_id}x"
tmp_body=$(mktemp)
email="smoke-${run_id}@example.com"
password="${sentinel}x' OR 1=1 --"
access_token=""
logged_in=""
erased=""

trap cleanup EXIT

case "$1" in
passwords)
  passwords
  ;;
*) usage ;;
esac
