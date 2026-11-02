#!/bin/sh
# The superuser's session (docs/OPERATIONS.md): sign in once, list pending
# organisation requests, approve or reject them, sign out on exit. Run on the
# server with `make superuser`; the prod port (9443) listens on the server's
# loopback address only. Dev: `make superuser SUPERUSER_URL=https://localhost:8443/api/core`.
#
# The password is read without echo and never put on a command line; tokens
# stay in this process and a private temporary folder deleted on exit.
set -eu

url=${1:-https://127.0.0.1:9443/api/core}
here=$(cd "$(dirname "$0")" && pwd)
cert=${SUPERUSER_CACERT:-$here/../certs/cert.pem}
# Seconds a request may take before it counts as "no answer" (tests set it
# lower); the sign-out on exit gets at most 10, so quitting never hangs.
limit=${SUPERUSER_MAX_TIME:-30}

fail() { printf 'error: %s\n' "$1" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || fail "curl is not installed"
command -v jq >/dev/null 2>&1 || fail "jq is not installed"
# 00 is a number too, and curl reads --max-time 0 as no limit
case $limit in '' | *[!0-9]*) limit=0 ;; esac
[ "$limit" -gt 0 ] || fail "SUPERUSER_MAX_TIME must be a whole number of seconds above 0"
[ -r "$cert" ] || fail "cannot read the certificate $cert (run 'make init-certs', or set SUPERUSER_CACERT)"

umask 077
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-superuser.XXXXXX")
refresh=""
echo_off=no

finish() {
  [ "$echo_off" = no ] || stty echo
  if [ -n "$refresh" ]; then
    R=$refresh jq -n '{refreshToken: env.R}' >"$work/req"
    [ "$limit" -le 10 ] || limit=10
    if [ "$(call POST /auth/logout "$work/req")" = 204 ]; then
      echo "Signed out."
    else
      echo "warning: sign-out failed; the session ends by itself in 30 days" >&2
    fi
  fi
  rm -rf "$work"
}
trap finish EXIT
trap 'exit 130' INT TERM

# call <method> <path> [body file]: prints the HTTP status, body in $work/body;
# 000 when there was no answer within $limit seconds (curl prints its own
# reason on stderr)
call() {
  set -- "$1" "$2" "${3:-}"
  if [ -n "$3" ]; then
    code=$(curl -sS --connect-timeout 5 --max-time "$limit" --cacert "$cert" -X "$1" -o "$work/body" -w '%{http_code}' \
      -H @"$work/auth" -H 'Content-Type: application/json' \
      --data-binary @"$3" "$url$2") || code=000
  else
    code=$(curl -sS --connect-timeout 5 --max-time "$limit" --cacert "$cert" -X "$1" -o "$work/body" -w '%{http_code}' \
      -H @"$work/auth" "$url$2") || code=000
  fi
  printf '%s' "$code"
}

# unexpected <status> <what>: stop with Core's message
unexpected() {
  case $1 in
    000) fail "$2: no answer from $url (is the stack running?)" ;;
    401) fail "$2: the session has expired (15 minutes); start again" ;;
    *) fail "$2: HTTP $1: $(jq -r '.detail // .message // empty' "$work/body" 2>/dev/null || true)" ;;
  esac
}

: >"$work/auth"
printf 'Email: '
IFS= read -r email || fail "no email given"
# Echo off before the prompt: a reply typed right after it is not shown.
if [ -t 0 ]; then stty -echo; echo_off=yes; fi
printf 'Password: '
IFS= read -r password || fail "no password given"
if [ "$echo_off" = yes ]; then stty echo; echo_off=no; echo; fi

E=$email P=$password jq -n '{email: env.E, password: env.P}' >"$work/req"
password=""
status=$(call POST /auth/login "$work/req")
rm -f "$work/req"
case $status in
  200) ;;
  401) fail "wrong email or password" ;;
  *) unexpected "$status" "sign-in" ;;
esac
access=$(jq -er .accessToken "$work/body") || fail "sign-in: no access token in the answer"
refresh=$(jq -er .refreshToken "$work/body") || fail "sign-in: no refresh token in the answer"
printf 'Authorization: Bearer %s\n' "$access" >"$work/auth"

status=$(call GET /auth/me)
[ "$status" = 200 ] || unexpected "$status" "account"
id=$(jq -er .id "$work/body") || fail "account: no id in the answer"
echo "Signed in as $email (account id $id)."

list() {
  status=$(call GET /organization-requests)
  case $status in
    200) ;;
    403) fail "this account is not a superuser: the infra operator adds $id to SUPERUSER_USER_IDS and restarts core-backend" ;;
    *) unexpected "$status" "list" ;;
  esac
  cp "$work/body" "$work/list"
  jq -r '.[].id' "$work/list" >"$work/ids"
  if [ ! -s "$work/ids" ]; then
    echo "No pending requests."
    return
  fi
  jq -r 'to_entries[] | "\(.key + 1). \(.value.organizationName) — \(.value.address // "no address")\n   requested \(.value.createdAt // "?") by account \(.value.requesterUserId)"' "$work/body"
}

# review <number> <APPROVED|REJECTED> [reason]
review() {
  case $1 in
    '' | *[!0-9]*) echo "Give the request's number from the list, e.g. 'a 1'."; return ;;
  esac
  request=$(sed -n "${1}p" "$work/ids")
  if [ -z "$request" ]; then
    echo "No request $1 in the last list; type 'l' to list again."
    return
  fi
  name=$(jq -r --arg n "$1" '.[($n | tonumber) - 1].organizationName' "$work/list")
  printf 'Set "%s" to %s? [y/N] ' "$name" "$2"
  IFS= read -r answer || answer=""
  if [ "$answer" != y ]; then
    echo "Nothing changed."
    return
  fi
  S=$2 N=${3:-} jq -n 'if env.S == "APPROVED" then {status: env.S} else {status: env.S, rejectionReason: env.N} end' >"$work/req"
  status=$(call PATCH "/organization-requests/$request" "$work/req")
  case $status in
    200) echo "Done: $(jq -r '"\(.organizationName) is \(.status)"' "$work/body")." ;;
    404 | 409) echo "Not changed: $(jq -r '.detail' "$work/body")" ;;
    # Never sent again: Core may have applied it before the answer was lost.
    000) fail "review: no answer from $url; the change may or may not have been made. Start again and list the requests before deciding again" ;;
    *) unexpected "$status" "review" ;;
  esac
}

list
while :; do
  printf '\n[l]ist, [a]pprove <n>, [r]eject <n>, [q]uit: '
  IFS= read -r line || break
  # "a 1" and "a1" both work: drop the spaces, letters first, number after
  line=$(printf '%s' "$line" | tr -d ' ')
  command=${line%%[0-9]*}
  number=${line#"$command"}
  case $command in
    l) list ;;
    a) review "$number" APPROVED ;;
    r)
      printf 'Reason (the requester sees it): '
      IFS= read -r reason || break
      if [ -z "$reason" ]; then echo "A rejection needs a reason; nothing changed."; else review "$number" REJECTED "$reason"; fi
      ;;
    q) break ;;
    '') ;;
    *) echo "Unknown command '$command'." ;;
  esac
done
