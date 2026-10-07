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

probe() {
  local path="$1" content_type="$2" body="$3" next_action="${4:-}"
  if [ -n "$next_action" ]; then
    curl --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -b "$cookies" \
      -H "Content-Type: $content_type" \
      -H "Next-Action: $next_action" \
      -d "$body" "$base_url$path" || true
  else
    curl --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -b "$cookies" \
      -H "Content-Type: $content_type" \
      -d "$body" "$base_url$path" || true
  fi
}

leaks() {
  code=$(probe "/api/core/auth/login?probe=A${run_id}&q=1%27%20OR%20%271%27%3D%271" "application/json" \
    "$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')")
  [ "$code" = 403 ] || fail "probe A" "$code" "body"

  local array_body
  array_body="$(jq -nc --arg e "$email" --arg p "$password" '[{email: $e, password: $p, passwordConfirmation: $p, inviteCode: $p}]')"

  code=$(probe "/?probe=B${run_id}&q=1%27%20OR%20%271%27%3D%271" "text/plain;charset=UTF-8" "$array_body" "abc123")
  [ "$code" = 403 ] || fail "probe B" "$code" "body"

  local since=$((run_id - 60))
  for marker in "A${run_id}" "B${run_id}"; do
    local i=0
    until docker logs --since "$since" "$container" 2>&1 | jq -enR --arg m "$marker" '[inputs | fromjson? | select(.transaction.request.uri | contains($m))] | length > 0' >/dev/null; do
      i=$((i + 1))
      [ "$i" -ge 5 ] && fail "record ${marker} missing" "none"
      sleep 1
    done
  done

  if lines=$(docker logs --since "$since" "$container" 2>&1 | grep -iF "$sentinel"); then
    echo "$lines"
    fail "sentinel in logs" "leak"
  fi

  code=$(probe "/?probe=C${run_id}" "text/plain;charset=UTF-8" "$array_body" "abc123")
  [ "$code" = 404 ] || fail "probe C" "$code" "body"
}

[ $# -ge 3 ] || usage

base_url="$2"
run_id="$3"
container=${4:-"agora-nginx-1"}
ca_file=${CURL_CA:-infra/certs/cert.pem}
sentinel="S${run_id}x"
cookies="session=${sentinel}; back=/a/../b"
tmp_body=$(mktemp)
email="smoke-${run_id}@example.com"
password="${sentinel}x' OR 1=1 --"
access_token=""
logged_in=""
erased=""

trap cleanup EXIT

case "$1" in
passwords) passwords ;;
leaks) leaks ;;
*) usage ;;
esac
