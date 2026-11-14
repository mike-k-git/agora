#!/bin/sh
# End-to-end check of the mail service (#183) on a running stack: Core sends
# one mail of each purpose through its real mail service to Mailpit, and each
# arrives once, under its delivery id, with the link its purpose needs; no log
# line on the way holds the address.
#
# The mails are samples (core/backend/src/commands/send-sample-mails.ts): their
# tokens match no account, so the links are checked for shape. The script also
# opens each invite link through nginx and fails when the nginx log holds its
# token.
#
# Usage: mail-smoke.sh <compose command> <origin of the links>
#   e.g. mail-smoke.sh "docker compose -f ... --env-file ..." https://localhost:8443
# Needs curl and python3, Mailpit's page on http://127.0.0.1:8025, and nginx
# and the frontend on <origin of the links>.
set -eu

[ $# -eq 2 ] || { echo "usage: $0 <compose command> <origin of the links>" >&2; exit 2; }
dc=$1
origin=$2
mailpit=http://127.0.0.1:8025

fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
# Every call to Mailpit or nginx has a deadline: a server that accepts and never
# answers fails the test instead of hanging it.
get() { curl -fsS --connect-timeout 5 --max-time 20 "$@"; }
pass() { printf '  ok  %s\n' "$1"; checks=$((checks + 1)); }
checks=0

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v python3 >/dev/null 2>&1 || fail "python3 is required"
get "$mailpit/readyz" >/dev/null 2>&1 ||
  fail "Mailpit does not answer on $mailpit: start the stack (make dev-detach) and retry"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

# JSON field from stdin: json <python expression on d>
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

local_part="mail-smoke-$(date +%s)-$$"
domain=example.test
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Dev runs Core from source with tsx; the prod image has only the build.
# $dc is a command line, split on purpose; $1 belongs to the inner sh.
# shellcheck disable=SC2086,SC2016
$dc exec -T core-backend sh /usr/local/bin/with-secrets.sh sh -c '
  if [ -x node_modules/.bin/tsx ]; then exec node_modules/.bin/tsx src/commands/send-sample-mails.ts "$1"
  else exec node dist/commands/send-sample-mails.js "$1"; fi' sh "$local_part@$domain" \
  >"$tmp/results" 2>"$tmp/command-log" ||
  fail "send-sample-mails did not send every mail: $(cat "$tmp/results" "$tmp/command-log")"
[ -s "$tmp/results" ] || fail "send-sample-mails printed no result"

purposes="verify-email reset-password invite-existing-account invite-new-address export-done account-erased"
for purpose in $purposes; do
  line=$(grep "^$purpose " "$tmp/results") || fail "$purpose: no result line"
  # shellcheck disable=SC2086 # "<purpose> <delivery id> <outcome> [reason]"
  set -- $line
  [ "${3:-}" = accepted ] || fail "$purpose: outcome '${3:-} ${4:-}', expected accepted"
  delivery_id=$2

  get -G "$mailpit/api/v1/search" --data-urlencode "query=to:\"$local_part+$purpose@$domain\"" >"$tmp/search" ||
    fail "$purpose: Mailpit search failed"
  count=$(json 'd["messages_count"]' <"$tmp/search")
  [ "$count" = 1 ] || fail "$purpose: $count mails in Mailpit, expected 1"
  id=$(json 'd["messages"][0]["ID"]' <"$tmp/search")
  get "$mailpit/api/v1/message/$id" >"$tmp/$purpose.json" || fail "$purpose: Mailpit message $id unreadable"

  message_id=$(json 'd["MessageID"]' <"$tmp/$purpose.json")
  [ "$message_id" = "$delivery_id@agora.mail" ] || fail "$purpose: Message-ID $message_id, expected $delivery_id@agora.mail"

  # Mail text has CRLF line ends; the link checks below anchor on the end.
  json 'd["Text"].replace("\r", "")' <"$tmp/$purpose.json" >"$tmp/$purpose.txt"
  token='[A-Za-z0-9_-]\{43\}$'
  case $purpose in
    verify-email) link="$origin/verify-email#token=$token" ;;
    reset-password) link="$origin/reset-password#token=$token" ;;
    invite-existing-account) link="$origin/join#invite=$token" ;;
    invite-new-address) link="$origin/register#invite=$token" ;;
    export-done) link="$origin/\$" ;;
    account-erased) link="" ;;
  esac
  if [ -n "$link" ]; then
    grep -q ": $link" "$tmp/$purpose.txt" || fail "$purpose: no line ending in a link like $link in the text part"
  else
    rc=0; grep -q 'https\{0,1\}://' "$tmp/$purpose.txt" || rc=$?
    [ "$rc" -eq 1 ] || fail "$purpose: the text part holds a link, expected none (grep status $rc)"
  fi
  case $purpose in
    invite-*)
      line=$(grep -F "invite=" "$tmp/$purpose.txt") || fail "$purpose: no invite line"
      invite_token=$(echo "$line" | sed -nE 's/.*[?#]invite=([A-Za-z0-9_-]{43})$/\1/p')
      [ -n "$invite_token" ] || fail "$purpose: no invite token in the text part"
      invite_link=${line##*: }
      get -L --cacert infra/certs/cert.pem -o /dev/null "$invite_link" || fail "$purpose: nginx did not answer the link"
      echo "$purpose $invite_token" >> "$tmp/invite-tokens" ;;
  esac
  pass "$purpose: accepted, in Mailpit once, Message-ID = delivery id, link $( [ -n "$link" ] && echo ok || echo none)"
done

# shellcheck disable=SC2086
$dc logs --no-color --since "$started" nginx > "$tmp/nginx-log" 2>&1 || fail "could not read the nginx log"
for request in '"GET /join[ ?]' '"GET /register[ ?]' '"GET /login?next=%2Fjoin[ %]'; do
  grep -q "$request" "$tmp/nginx-log" || fail "the nginx log does not hold $request"
done

while read -r purpose invite_token; do
  if grep -F -- "$invite_token" "$tmp/nginx-log"; then fail "$purpose: the nginx log holds the token of the invite link"; fi
done < "$tmp/invite-tokens"
pass "the nginx log does not hold the token of an invite link"

# No address in the logs. Control first: the same grep finds the address in
# a Mailpit message, so a pattern that cannot match does not pass the check.
grep -q "$local_part" "$tmp/verify-email.json" || fail "control: the address is not in the Mailpit message, the grep is broken"
grep -q "$(sed -n 's/^verify-email \([^ ]*\) .*/\1/p' "$tmp/results")" "$tmp/command-log" ||
  fail "control: the command's log lines do not name the delivery id"
# shellcheck disable=SC2086
$dc logs --no-color --since "$started" core-backend mailpit >"$tmp/stack-log" 2>&1 || fail "could not read the stack's logs"
for source in command-log stack-log; do
  rc=0; grep -q "$local_part" "$tmp/$source" || rc=$?
  [ "$rc" -eq 1 ] || fail "$source holds the address (grep status $rc)"
done
pass "no address in the command's log lines nor in the logs of core-backend and mailpit"

ids=$(for purpose in $purposes; do json 'd["ID"]' <"$tmp/$purpose.json"; done |
  python3 -c 'import json,sys; print(json.dumps({"IDs": sys.stdin.read().split()}))')
get -X DELETE -H 'Content-Type: application/json' -d "$ids" "$mailpit/api/v1/messages" >/dev/null ||
  fail "could not delete the sample mails from Mailpit"

printf 'mail: all %s checks passed\n' "$checks"
