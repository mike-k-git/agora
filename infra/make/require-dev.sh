#!/bin/sh
# Refuses unless the running core-backend is the dev one (NODE_ENV=development).
# Dev and prod run as the same Compose project, so a dev command reaches
# prod's containers when prod runs. `make stop-dev` and `make test-seed-rerun`
# call this before they change anything.
#
#   require-dev.sh [hint]   hint: a line printed after a refusal (what to do)
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
hint=${1:-}

dc() {
  docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.dev.yml" \
    --env-file "$root/.env.example" --env-file "$root/.env.dev" "$@"
}

refuse() {
  printf 'error: %s; nothing was changed.\n' "$1" >&2
  [ -z "$hint" ] || printf '%s\n' "$hint" >&2
  exit 1
}

dc exec -T core-backend true </dev/null >/dev/null 2>&1 \
  || refuse "the dev core-backend is not running, so this cannot tell dev from prod"
node_env=$(dc exec -T core-backend printenv NODE_ENV </dev/null 2>/dev/null) || node_env=""
[ "$node_env" = development ] \
  || refuse "the running core-backend is not the dev one (NODE_ENV=${node_env:-unset})"
