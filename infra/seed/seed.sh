#!/bin/sh
# Fills Core with the demo scenario (#198): buildings, units, one account per
# role (all with the password 12345678) and motions; in dev also closed ones,
# which takes about 3 minutes (docs/OPERATIONS.md). Runs the seed-scenario command
# inside the running core-backend, which writes through Core's own services
# and then signs every account in to check the result. Safe to run again: what
# exists is left alone.
#
#   seed.sh dev     `make seed`: the dev stack
#   seed.sh reset   `make seed-reset`: dev only; empties Core's database
#                   (its volume), starts Core again, then seeds
#   seed.sh prod    `make seed-evaluation`: the prod stack, for the
#                   evaluation; asks for "yes" first (SEED_CONFIRM=yes skips
#                   the question)
#
# ENV_FILE (default .env.prod) can be set for prod.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
mode=${1:-}

fail() { printf 'error: %s\n' "$1" >&2; exit 1; }

case $mode in
  dev | reset)
    dc() {
      docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.dev.yml" \
        --env-file "$root/.env.example" --env-file "$root/.env.dev" "$@"
    }
    want_env=development
    stack=dev
    start_hint="Start dev with 'make dev-detach' first."
    ;;
  prod)
    env_file=${ENV_FILE:-$root/.env.prod}
    [ -r "$env_file" ] || fail "cannot read $env_file (copy .env.example to it, then run 'make prod')"
    dc() {
      docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.prod.yml" \
        --env-file "$env_file" "$@"
    }
    want_env=production
    stack=prod
    start_hint="Start prod with 'make prod' and create the superuser with 'make superuser-create' first."
    ;;
  *) fail "usage: seed.sh dev|reset|prod" ;;
esac

# Dev and prod share the Compose project name: with the other stack up, exec
# would reach the wrong core-backend.
dc exec -T core-backend true </dev/null >/dev/null 2>&1 \
  || fail "core-backend is not running. $start_hint"
node_env=$(dc exec -T core-backend printenv NODE_ENV </dev/null 2>/dev/null) || node_env=""
[ "$node_env" = "$want_env" ] \
  || fail "the running core-backend is not the $stack one (NODE_ENV=${node_env:-unset}). Run 'make stop', start the right stack, then run this again."

if [ "$mode" = reset ]; then
  container=$(dc ps -q core-db)
  [ -n "$container" ] || fail "core-db is not running. $start_hint"
  volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Name}}{{end}}{{end}}' "$container")
  [ -n "$volume" ] || fail "could not find the volume of core-db; nothing was deleted"
  printf 'Deleting Core database volume %s (dev) and starting Core again\n' "$volume"
  # Everything that holds a connection to core-db stops with it.
  dc rm -sf core-backend core-db
  docker volume rm "$volume" >/dev/null
  # Migrations and the dev superuser run again before core-backend starts.
  dc up -d --wait core-backend
fi

if [ "$mode" = prod ] && [ "${SEED_CONFIRM:-}" != yes ]; then
  printf '%s\n' "This gives prod demo accounts that anyone reaching it can sign in to with the password 12345678."
  printf 'Type yes to go on: '
  IFS= read -r answer || answer=""
  [ "$answer" = yes ] || fail "not confirmed; nothing was written"
fi

# with-secrets.sh loads the database URL that Vault gives core-backend: a
# command started with exec does not get it otherwise.
if [ "$mode" = prod ]; then
  dc exec -T core-backend sh /usr/local/bin/with-secrets.sh node dist/commands/seed-scenario.js </dev/null
else
  dc exec -T core-backend sh /usr/local/bin/with-secrets.sh pnpm --silent seed:scenario </dev/null
fi
