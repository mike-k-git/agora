#!/bin/sh
# Creates the prod superuser account, on the server, with `make superuser-create`.
# The id is core-backend's SUPERUSER_BOOTSTRAP_ID, which Compose reads from
# .env.prod (written by `make init-prod`, run by `make prod`), so the running
# Core already lists it and this script never parses the env file. Asks for the
# email and the password (twice, without echo), then passes them on stdin to
# the create-superuser command inside core-backend. The password is never put
# on a command line, in the environment or in a file. An existing account is
# left alone: prod has no password reset.
#
# ENV_FILE (default .env.prod) can be set, for the tests.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
env_file=${ENV_FILE:-$root/.env.prod}
echo_off=no

fail() { printf 'error: %s\n' "$1" >&2; exit 1; }
dc() {
  docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.prod.yml" \
    --env-file "$env_file" "$@"
}
finish() { [ "$echo_off" = no ] || stty echo; }
trap finish EXIT
trap 'exit 130' INT TERM

# Compose prefers a variable of the shell to the env file: the account would
# get an id that the next start without it does not list.
[ -z "${SUPERUSER_BOOTSTRAP_ID+set}" ] \
  || fail "SUPERUSER_BOOTSTRAP_ID is set in this shell, and Compose would use it instead of $env_file. Run 'unset SUPERUSER_BOOTSTRAP_ID' and 'make prod', then run this again."
[ -r "$env_file" ] || fail "cannot read $env_file (copy .env.example to it, then run 'make prod')"
# </dev/null: exec would otherwise read the email and password piped in.
dc exec -T core-backend true </dev/null >/dev/null 2>&1 \
  || fail "core-backend is not running. Start prod with 'make prod' first."
# Dev and prod share the Compose project name, so with the dev stack up the
# exec reaches dev's core-backend, which has no dist/ to run.
node_env=$(dc exec -T core-backend printenv NODE_ENV </dev/null 2>/dev/null) || node_env=""
[ "$node_env" = production ] \
  || fail "the running core-backend is not the prod one (NODE_ENV=${node_env:-unset}). Stop the dev stack with 'make stop', start prod with 'make prod', then run this again."
# Every check before the password is asked for; it says what is wrong.
dc exec -T core-backend sh /usr/local/bin/with-secrets.sh node dist/commands/create-superuser.js --check </dev/null || exit 1

# read_secret <prompt>: one line, without echo on a terminal
read_secret() {
  # Echo off before the prompt: a reply typed right after it is not shown.
  if [ -t 0 ]; then stty -echo; echo_off=yes; fi
  printf '%s' "$1"
  IFS= read -r secret || secret=""
  if [ "$echo_off" = yes ]; then stty echo; echo_off=no; echo; fi
}

printf 'Superuser email: '
IFS= read -r email || fail "no email given"
[ -n "$email" ] || fail "no email given"
read_secret 'Password (8 to 128 characters): '
password=$secret
[ -n "$password" ] || fail "no password given"
read_secret 'Password again: '
[ "$secret" = "$password" ] || fail "the two passwords differ; nothing was created"

# printf is built into the shell: the password never appears in a process list.
printf '%s\n%s\n' "$email" "$password" \
  | dc exec -T core-backend sh /usr/local/bin/with-secrets.sh node dist/commands/create-superuser.js
