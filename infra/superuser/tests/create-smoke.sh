#!/bin/sh
# Tests for `make superuser-create` (infra/superuser/create.sh) against a
# running prod core-backend, started from this folder with `make init-prod`
# and `docker compose ... up -d core-backend`. It creates THE superuser
# account (SUPERUSER_BOOTSTRAP_ID) with a test password, so it runs only on a
# stack that is thrown away afterwards: pass --throwaway-stack to confirm.
# Needs docker, jq and expect. .env.prod is read, never changed.
set -eu

[ "${1:-}" = --throwaway-stack ] || {
  echo "usage: $0 --throwaway-stack   (creates the superuser account with a test password)" >&2
  exit 2
}
command -v jq >/dev/null 2>&1 || { echo "jq is required" >&2; exit 2; }
command -v expect >/dev/null 2>&1 || { echo "expect is required" >&2; exit 2; }

root=$(cd "$(dirname "$0")/../../.." && pwd)
script="$root/infra/superuser/create.sh"
env_file="$root/.env.prod"
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-superuser-create.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
dc() {
  docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.prod.yml" \
    --env-file "$env_file" "$@"
}
# core <method> <path> [token]: the JSON body on stdin; prints "<status> <body>"
core() {
  dc exec -T core-backend node -e '
    const [method, path, token] = process.argv.slice(1);
    let body = "";
    process.stdin.on("data", (c) => { body += c; }).on("end", async () => {
      const headers = token ? { authorization: "Bearer " + token } : {};
      if (body) headers["content-type"] = "application/json";
      const r = await fetch("http://localhost:3000" + path, { method, headers, body: body || undefined });
      process.stdout.write(r.status + " " + (await r.text()));
    });' "$@"
}
# login <email> <password>: prints the status code; the token goes to $work/token
login() {
  out=$(jq -nc --arg e "$1" --arg p "$2" '{email: $e, password: $p}' | core POST /auth/login)
  printf '%s' "${out#* }" | jq -r '.accessToken // empty' >"$work/token" 2>/dev/null || : >"$work/token"
  printf '%s' "${out%% *}"
}
# create <env file> <email> <password> <password again>: exit code; output in $work/out
create() {
  rc=0
  printf '%s\n%s\n%s\n' "$2" "$3" "$4" | ENV_FILE=$1 sh "$script" >"$work/out" 2>&1 || rc=$?
  return "$rc"
}
# refused <name> <text> <create args...>: non-zero exit, the message, and the
# test email still cannot sign in (nothing was created)
refused() {
  name=$1 text=$2
  shift 2
  if create "$@"; then bad "$name: exited 0"; return; fi
  if ! grep -q -- "$text" "$work/out"; then bad "$name: message lacks '$text': $(cat "$work/out")"; return; fi
  if [ "$(login "$email" "$password")" != 401 ]; then bad "$name: the account exists afterwards"; return; fi
  pass "$name"
}

email="superuser-$$@example.org"
password="smoke-pass-$$-ok"
other_email="resident-$$@example.org"
id=$(grep '^SUPERUSER_BOOTSTRAP_ID=' "$env_file" | head -n 1 | cut -d= -f2-)
[ -n "$id" ] || { echo "SUPERUSER_BOOTSTRAP_ID is empty in $env_file: run 'make init-prod' and start core-backend" >&2; exit 2; }
[ "$(login "$email" "$password")" = 401 ] || { echo "core-backend does not answer, or $email exists already" >&2; exit 2; }

# 1. refused before anything is created
refused "the two passwords differ" "the two passwords differ" "$env_file" "$email" "$password" "$password-typo"
refused "a password sign-in refuses" "8 to 128 characters" "$env_file" "$email" short short
refused "an email sign-in refuses" "not an address sign-in accepts" "$env_file" admin@agora "$password" "$password"
refused "an empty email" "no email given" "$env_file" "" "$password" "$password"
if printf '%s\n%s\n%s\n' "$email" "$password" "$password" | SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-111111111111 sh "$script" >"$work/out" 2>&1; then
  bad "the id set in the shell: exited 0"
elif grep -q "set in this shell" "$work/out" && [ "$(login "$email" "$password")" = 401 ]; then
  pass "the id set in the shell"
else
  bad "the id set in the shell: $(cat "$work/out")"
fi
registered=$(jq -nc --arg e "$other_email" '{email: $e, password: "resident-pass-1"}' | core POST /auth/register)
if [ "${registered%% *}" = 201 ]; then
  refused "an email held by another account" "belongs to account" "$env_file" "$other_email" "$password" "$password"
else
  bad "could not register $other_email: $registered"
fi

# The checks run before any prompt and name the id Compose gave Core, which
# is the one in .env.prod
if grep -q "ready to create the superuser account $id" "$work/out" \
  && [ "$(head -n 1 "$work/out")" = "create-superuser: ready to create the superuser account $id" ]; then
  pass "the checks run first and name the id from .env.prod"
else
  bad "checks before the prompt: $(cat "$work/out")"
fi

# 2. created: signs in, and has superuser rights; a resident's token does not
if create "$env_file" "$email" "$password" "$password" && grep -q "created the superuser account $id" "$work/out"; then
  pass "creates the account under SUPERUSER_BOOTSTRAP_ID"
else
  bad "create: $(cat "$work/out")"
fi
if [ "$(login "$email" "$password")" = 200 ]; then
  listed=$(core GET /organization-requests "$(cat "$work/token")" </dev/null)
  if [ "${listed%% *}" = 200 ]; then pass "the account signs in and lists organization requests"; else bad "superuser listing: $listed"; fi
else
  bad "the new account cannot sign in"
fi
if [ "$(login "$other_email" resident-pass-1)" = 200 ]; then
  listed=$(core GET /organization-requests "$(cat "$work/token")" </dev/null)
  if [ "${listed%% *}" = 403 ]; then pass "control: a resident's token is refused on the same route"; else bad "resident listing: $listed"; fi
else
  bad "the resident cannot sign in"
fi

# 3. a second run with another password changes nothing
if create "$env_file" "$email" "other-pass-123" "other-pass-123" && grep -q "already exists; nothing was changed" "$work/out" \
  && [ "$(login "$email" "$password")" = 200 ] && [ "$(login "$email" other-pass-123)" = 401 ]; then
  pass "a second run leaves the account and its password alone"
else
  bad "second run: $(cat "$work/out")"
fi

# 4. on a terminal the password is not echoed: the output of the session
# never contains it
# shellcheck disable=SC2016 # Tcl variables, expanded by expect
EMAIL=$email PASSWORD=$password ENV_FILE=$env_file SCRIPT=$script expect -c '
  set timeout 60
  log_user 0
  spawn sh $env(SCRIPT)
  expect "email: " { send -- "$env(EMAIL)\r" } timeout { exit 3 }
  expect "characters): " { send -- "$env(PASSWORD)\r" } timeout { exit 3 }
  expect "again: " { send -- "$env(PASSWORD)\r" } timeout { exit 3 }
  expect eof
  set out $expect_out(buffer)
  puts -nonewline $out
  catch wait result
  exit [lindex $result 3]
' >"$work/tty" 2>&1 && tty_rc=0 || tty_rc=$?
if [ "$tty_rc" = 0 ] && grep -q "already exists" "$work/tty" && ! grep -q -- "$password" "$work/tty"; then
  pass "on a terminal the password is not echoed"
else
  bad "terminal run (exit $tty_rc): $(cat "$work/tty")"
fi

# 5. the password is in no file, log or container setting
if grep -q -- "$password" "$env_file"; then bad "the password is in $env_file"; else pass "the password is not in .env.prod"; fi
if dc logs core-backend 2>&1 | grep -q -- "$password"; then bad "the password is in core-backend's log"; else pass "the password is not in core-backend's log"; fi
if docker inspect "$(dc ps -q core-backend)" | grep -q -- "$password"; then bad "the password is in core-backend's settings"; else pass "the password is not in core-backend's settings"; fi

# 6. the dev superuser seed is not in the prod image
if dc exec -T core-backend test -e dist/commands/seed-dev-superuser.js </dev/null; then
  bad "the dev seed is in the prod image"
elif dc exec -T core-backend test -e dist/commands/create-superuser.js </dev/null; then
  pass "the prod image has create-superuser and not the dev seed"
else
  bad "create-superuser is missing from the prod image"
fi

# 7. core-backend stopped: a clear message; started again afterwards
dc stop core-backend >/dev/null 2>&1
if create "$env_file" "$email" "$password" "$password"; then bad "with core-backend stopped: exited 0"
elif grep -q "core-backend is not running" "$work/out"; then pass "with core-backend stopped: says so"
else bad "with core-backend stopped: $(cat "$work/out")"; fi
dc start core-backend >/dev/null 2>&1

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else echo "RESULT: $fails failed" >&2; exit 1; fi
