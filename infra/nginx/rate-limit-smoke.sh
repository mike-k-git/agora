#!/usr/bin/env bash
# Checks the Server Action rate limit of nginx (nginx.conf, nginx.prod.conf),
# with the login and register actions: from one client, 10 calls at once per
# action pass and the 11th gets 429, on whatever path the action is posted to,
# while pages and POSTs without a Next-Action header stay unlimited. Run it
# last: it uses up this client's limit for about a minute, and needs a client
# that made no login or register attempt in the minute before.
set -euo pipefail

usage() {
  echo "usage: $0 <base-url>" >&2
  exit 2
}

fail() {
  printf 'FAIL %s\n' "$1" >&2
  exit 1
}

pass() {
  printf '  ok  %s\n' "$1"
  checks=$((checks + 1))
}

# The id of the Server Action exported as <name>, read from the JS a page
# loads; it changes with every build. Pages load every action (they import
# them through one module), and each reference ends with its export name:
# createServerReference("<id>", callServer, void 0, findSourceMapURL, "login").
# The prod build chains references with commas, so the JS is cut before each
# one and only that reference's own arguments, up to its ")", are read.
action_id() {
  local path="$1" name="$2" chunk ids
  : >"$tmp/js"
  for chunk in $(curl --cacert "$ca_file" -sf "$base_url$path" | grep -o '/_next/static/[^"]*\.js' | sort -u); do
    curl --cacert "$ca_file" -sf "$base_url$chunk" >>"$tmp/js"
  done
  ids=$(awk '{ gsub(/createServerReference/, "\ncreateServerReference"); print }' "$tmp/js" |
    grep -o -E '^createServerReference[^(]{0,40}\("[0-9a-f]{40,}"[^)]{0,1000}\)' |
    grep -E "\"$name\"\)\$" | grep -o -E '"[0-9a-f]{40,}"' | tr -d '"' | sort -u || true)
  [ "$(printf '%s\n' "$ids" | grep -c .)" = 1 ] ||
    fail "$path: expected one id for the Server Action $name in its JS, found: ${ids:-none}"
  printf '%s' "$ids"
}

# One attempt, the way the browser's form sends it: prints the status and
# keeps the body in $tmp/body.<n>.
attempt() {
  local path="$1" id="$2" body="$3" n="$4"
  curl --path-as-is --cacert "$ca_file" -s -o "$tmp/body.$n" -w '%{http_code}' \
    -X POST "$base_url$path" \
    -H "Next-Action: $id" \
    -H 'Accept: text/x-component' \
    -H 'Content-Type: text/plain;charset=UTF-8' \
    --data "$body" || true
}

# 11 attempts sent at the same moment, so the 6 s refill can't let one more
# through: exactly 10 must reach the app (its own refusal in the body) and 1
# must get 429 from nginx.
burst() {
  local path="$1" id="$2" body="$3" i passed=0 refused=0
  for i in $(seq 1 11); do
    attempt "$path" "$id" "$body" "$i" >"$tmp/code.$i" &
  done
  wait
  for i in $(seq 1 11); do
    case "$(cat "$tmp/code.$i")" in
      429) refused=$((refused + 1)) ;;
      200)
        grep -q '"ok":false' "$tmp/body.$i" ||
          fail "POST $path attempt $i: 200 without the app's refusal in the body"
        passed=$((passed + 1))
        ;;
      *) fail "POST $path attempt $i: unexpected status $(cat "$tmp/code.$i")" ;;
    esac
  done
  if [ "$refused" = 11 ]; then
    fail "POST $path: all 11 got 429; an earlier run used up the limit, wait a minute and run again"
  fi
  if [ "$passed" != 10 ] || [ "$refused" != 1 ]; then
    fail "POST $path: expected 10 passed and 1 refused, got $passed passed and $refused refused"
  fi
  pass "POST $path: 10 attempts at once pass, the 11th gets 429"
}

[ $# -eq 1 ] || usage
base_url="$1"
ca_file=${CURL_CA:-infra/certs/cert.pem}
checks=0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

login_id=$(action_id /login login)
register_id=$(action_id /register register)

# A wrong password for an address with no account, and an invalid sign-up:
# both refused by the app, so the run creates nothing.
login_body='[{"email":"rate-limit-smoke@example.com","password":"wrong-password-123"}]'
register_body='[{"email":"not-an-email","password":"x"}]'

burst /login "$login_id" "$login_body"

code=$(attempt "/login?probe=1" "$login_id" "$login_body" q)
[ "$code" = 429 ] || fail "POST /login?probe=1 while blocked: $code, expected 429 (a query string must not reset the count)"
code=$(attempt "/log%69n" "$login_id" "$login_body" e)
[ "$code" = 429 ] || fail "POST /log%69n while blocked: $code, expected 429 (an encoded path must not reset the count)"
pass "POST /login with a query string or an encoded path is still refused"

# Next runs an action on any path it is posted to, so the limit follows the
# action, not the path: the login action posted elsewhere is still refused.
for path in / /does-not-exist; do
  code=$(attempt "$path" "$login_id" "$login_body" "other")
  [ "$code" = 429 ] || fail "POST $path with the login action while blocked: $code, expected 429"
done
pass "the login action posted to / or to an unknown path is still refused"

code=$(curl --cacert "$ca_file" -s -o /dev/null -w '%{http_code}' "$base_url/login")
[ "$code" = 200 ] || fail "GET /login while blocked: $code, expected 200"
pass "GET /login still loads while its POST is refused"

burst /register "$register_id" "$register_body"

for i in $(seq 1 12); do
  code=$(curl --cacert "$ca_file" -s -o /dev/null -w '%{http_code}' -X POST --data x "$base_url/")
  [ "$code" != 429 ] || fail "POST / attempt $i got 429; a POST without a Next-Action header may not be limited"
done
pass "12 POSTs to / without a Next-Action header are not limited"

printf 'rate limit: all %s checks passed\n' "$checks"
