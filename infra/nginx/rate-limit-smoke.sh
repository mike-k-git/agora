#!/usr/bin/env bash
# Checks the Server Action rate limit of nginx (nginx.conf, nginx.prod.conf),
# with the login and register actions: from one client, 10 calls at once per
# action pass and the 11th gets 429, on whatever path the action is posted to,
# while pages and POSTs without a Next-Action header stay unlimited; and that
# a flood of made-up action ids neither gets through nor resets the login
# count. Run it from the repository root, last: it uses up this client's limit
# for about a minute, and needs a client that made no Server Action call in
# the minute before.
set -euo pipefail

# Each request stops after 5 s without a connection and after 30 s in total (#245).
curl() {
  command curl --connect-timeout 5 --max-time 30 "$@"
}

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
# loads (action-id.sh); it changes with every build. Pages load every action:
# they import them through one module.
action_id() {
  local path="$1" name="$2" chunk id
  : >"$tmp/js"
  for chunk in $(curl --cacert "$ca_file" -sSf "$base_url$path" | grep -o '/_next/static/[^"]*\.js' | sort -u); do
    curl --cacert "$ca_file" -sSf "$base_url$chunk" >>"$tmp/js"
  done
  id=$(sh infra/nginx/action-id.sh "$name" "$tmp/js") ||
    fail "$path: no id for the Server Action $name in its JS (error above)"
  printf '%s' "$id"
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

# The per-IP zone must come before the auth zone in location /: nginx adds a
# state to each zone it checks until one refuses, so in the other order a
# flood of made-up action ids fills the auth zone even when refused. The live
# flood below can't see the swap (the per-IP zone refuses login either way
# until it refills), so the order is checked in the files themselves.
for conf in infra/nginx/nginx.conf infra/nginx/nginx.prod.conf; do
  order=$(grep -o -E 'limit_req zone=(actions|auth) ' "$conf" | tr '\n' ' ')
  [ "$order" = "limit_req zone=actions  limit_req zone=auth  " ] ||
    fail "$conf: expected limit_req zone=actions before zone=auth, found: ${order:-none}"
done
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

login_at=$SECONDS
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

# Made-up action ids, 8000 hex characters each so few of them fill the 1 MB
# auth zone: without the per-IP zone nginx then drops the oldest states, the
# blocked login one among them, and login passes again. With it, all but the
# first few are refused before they reach the auth zone.
start=$SECONDS
flood_passed=0
for i in $(seq 1 200); do
  code=$(attempt / "$(openssl rand -hex 4000)" '[]' flood)
  [ "$code" != 000 ] || fail "made-up action id $i: no answer"
  [ "$code" = 429 ] || flood_passed=$((flood_passed + 1))
done
allowed=$((31 + SECONDS - start + 1))
[ "$flood_passed" -le "$allowed" ] ||
  fail "200 made-up action ids: $flood_passed passed, expected at most $allowed (31 at once, then one a second)"
pass "200 made-up action ids from one client: $flood_passed passed, the rest got 429"

# The checks below send their calls at the same moment and count the 429s:
# both zones keep refilling (the per-IP one a slot a second, auth one every
# 6 s), so a single call can pass whenever a slot has just come back.

# The cost of the per-IP zone: every action of one client IP shares it, so
# right after the flood action ids the auth zone has never seen are refused.
# The zone gives back at most one slot while 3 calls run, so 2 get 429 at
# least; a call that passes reaches Next with an unknown id (404).
for i in 1 2 3; do
  attempt / "$(openssl rand -hex 20)" '[]' "shared.$i" >"$tmp/code.shared.$i" &
done
wait
refused=0
for i in 1 2 3; do
  [ "$(cat "$tmp/code.shared.$i")" != 429 ] || refused=$((refused + 1))
done
[ "$refused" -ge 2 ] ||
  fail "3 new action ids at once right after the flood: $refused got 429, expected 2 or more (all actions of one IP share one budget)"
pass "right after the flood, $refused of 3 new action ids from the same IP got 429"

# The flood must not reset the login count. Right after it, a login is
# refused by the per-IP zone whatever auth holds, so wait until that zone has
# 12 slots again, then send 11 logins at once: auth decides them. Kept, its
# count has refilled one slot per 6 s since the first burst, so a few pass;
# reset, 10 pass. Past 54 s auth would have refilled fully either way.
sleep 12
elapsed=$((SECONDS - login_at))
[ "$elapsed" -lt 50 ] ||
  fail "the second login burst started $elapsed s after the first, too late to tell a kept count from a reset one (under 50 s needed); run again on a less loaded machine"
for i in $(seq 1 11); do
  attempt /login "$login_id" "$login_body" "again.$i" >"$tmp/code.again.$i" &
done
wait
passed=0
for i in $(seq 1 11); do
  case "$(cat "$tmp/code.again.$i")" in
    429) ;;
    200)
      grep -q '"ok":false' "$tmp/body.again.$i" ||
        fail "POST /login after the flood, attempt $i: 200 without the app's refusal in the body"
      passed=$((passed + 1))
      ;;
    *) fail "POST /login after the flood, attempt $i: unexpected status $(cat "$tmp/code.again.$i")" ;;
  esac
done
[ "$passed" -ge 1 ] ||
  fail "11 logins 12 s after the flood: all got 429, expected the per-IP zone to have refilled and a few to pass"
[ "$passed" -lt 10 ] ||
  fail "11 logins ${elapsed} s after the first burst: $passed passed, expected fewer than 10 (the flood reset the login count)"
pass "the flood does not reset the login count: $passed of 11 logins passed ${elapsed} s after the first burst"

for i in $(seq 1 12); do
  code=$(curl --cacert "$ca_file" -s -o /dev/null -w '%{http_code}' -X POST --data x "$base_url/" || true)
  [ "$code" != 000 ] || fail "POST / attempt $i: no answer"
  [ "$code" != 429 ] || fail "POST / attempt $i got 429; a POST without a Next-Action header may not be limited"
done
pass "12 POSTs to / without a Next-Action header are not limited"

# Next also runs an action posted as a plain multipart form, the no-JavaScript
# path, with no Next-Action header and so outside the limit above. Its input
# rides in a field named $ACTION_1:0, and the WAF refuses that colon (CRS rule
# 922130): if a WAF exclusion ever lets it through, login is unlimited.
code=$(curl --cacert "$ca_file" -s -o /dev/null -w '%{http_code}' -X POST "$base_url/login" \
  -F "\$ACTION_REF_1=" -F "\$ACTION_1:0={\"id\":\"$login_id\",\"bound\":$login_body}" || true)
[ "$code" = 403 ] || fail "login posted as a form without a Next-Action header: $code, expected 403 from the WAF"
pass "login posted as a form without a Next-Action header is refused by the WAF"

printf 'rate limit: all %s checks passed\n' "$checks"
