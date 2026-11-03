#!/bin/sh
# Throwaway Agora stack for the end-to-end flow tests.
#
#   sh tests/e2e/stack.sh up     clone the current branch, start it, start the fixtures container
#   sh tests/e2e/stack.sh down   remove its containers, volumes and clone
#
# The clone lives outside the repo, in a folder named agora-e2e, so Compose names
# its project, containers and volumes agora-e2e-* and never touches the dev stack's
# agora-* volumes. Ports are fixed in the Compose files, so the dev stack must be
# stopped first (make stop). The prerequisites are created the way CI creates them
# (.github/workflows/smoke.yml, job smoke). The superuser is the one the dev seed
# creates (superuser@agora.local, core-seed-dev in docker-compose.dev.yml).
#
# Each test writes its own records into Core's database through the fixtures
# container (tests/e2e/fixtures/fixture.ts), which runs Core's tools image with
# the clone's fixtures mounted, so a test never depends on the routes it does
# not test, and the fixtures and Core's code come from the same revision.
set -eu

ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
BASE=${XDG_CACHE_HOME:-$HOME/.cache}/agora-e2e
DIR=$BASE/agora-e2e
STATE=$BASE/stack.env
REF=${E2E_REF:-$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)}
URL=https://localhost:8443
FIXTURES=agora-e2e-fixtures
# Equal to the clone's folder name, so Compose itself is unchanged; the smoke
# test's log check (infra/elk/tests/shipped.sh) reads it, default 'agora'.
export COMPOSE_PROJECT_NAME=agora-e2e

fail() { printf 'error: %s\n' "$1" >&2; exit 1; }
log() { printf '\n== %s\n' "$1"; }

dc() {
  docker compose -f docker-compose.base.yml -f docker-compose.dev.yml \
    --env-file .env.example --env-file .env.dev "$@"
}

env_value() {
  sed -n "s/^$1=//p" .env.dev | tail -n 1
}

up() {
  [ -z "$(docker ps -q --filter label=com.docker.compose.project=agora)" ] \
    || fail "the dev stack (Compose project 'agora') is running; stop it first: make stop"
  [ ! -e "$DIR" ] || fail "$DIR exists from an earlier run; remove it first: sh tests/e2e/stack.sh down"
  [ "$REF" != "HEAD" ] || fail "no branch is checked out; set E2E_REF to the branch to test"
  mkdir -p "$BASE"

  log "clone $REF into $DIR"
  git clone -q --recurse-submodules --branch "$REF" "$ROOT" "$DIR"
  cd "$DIR"
  printf 'E2E_COMMIT=%s\n' "$(git rev-parse --short HEAD)" > "$STATE"

  log "rename the fixed container and network names for project agora-e2e"
  sed -E -i.bak 's/agora-(vault|core-db|vms-db|nginx)-1/agora-e2e-\1-1/g' Makefile infra/nginx/waf-smoke.sh
  sed -E -i.bak 's/name: agora-(elk-)?network/name: agora-e2e-\1network/' docker-compose.base.yml
  rm -f Makefile.bak infra/nginx/waf-smoke.sh.bak docker-compose.base.yml.bak
  rc=0
  grep -qE 'agora-(vault|core-db|vms-db|nginx)-1|name: agora-(elk-)?network' \
    Makefile infra/nginx/waf-smoke.sh docker-compose.base.yml || rc=$?
  [ "$rc" -ne 0 ] || fail "a fixed agora-* name is left in the clone"
  [ "$rc" -eq 1 ] || fail "cannot read the clone's Makefile, waf-smoke.sh or docker-compose.base.yml"

  log "prerequisites, as CI creates them"
  cp .env.example .env.dev
  sh infra/keys/setup-env.sh init
  make certs
  make vault-init
  docker restart agora-e2e-vault-1 > /dev/null
  make dev-detach

  log "wait until make test-smoke passes (up to 5 min)"
  i=0
  until make test-smoke > "$BASE/smoke.log" 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 30 ] || fail "the stack never became healthy; see $BASE/smoke.log"
    sleep 10
  done

  # In dev, .env.dev is the source Vault is filled from (.env.example, "Signatures").
  # The fixtures read DATABASE_URL and DEV_SUPERUSER_PASSWORD from core-seed-dev's
  # Vault agent (with-secrets.sh); the access token secret is not in that
  # template, so it is passed in from here.
  superuser_id=$(env_value SUPERUSER_BOOTSTRAP_ID)
  secret=$(env_value CORE_ACCESS_TOKEN_SECRET)
  if [ -z "$superuser_id" ] || [ -z "$secret" ]; then
    fail "SUPERUSER_BOOTSTRAP_ID or CORE_ACCESS_TOKEN_SECRET is empty in $DIR/.env.dev"
  fi

  # The fixtures empty a database only if it carries this run's mark
  # (tests/e2e/fixtures/fixture.ts); the dev database never does.
  log "mark this run's Core database"
  run_id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  [ -n "$run_id" ] || fail "cannot generate a run id from /dev/urandom"
  db_user=$(env_value CORE_DB_USER)
  db_name=$(env_value CORE_DB_NAME)
  if [ -z "$db_user" ] || [ -z "$db_name" ]; then
    fail "CORE_DB_USER or CORE_DB_NAME is empty in $DIR/.env.dev"
  fi
  docker exec agora-e2e-core-db-1 psql -U "$db_user" -d "$db_name" -v ON_ERROR_STOP=1 -q \
    -c "COMMENT ON DATABASE \"$db_name\" IS 'agora-e2e:$run_id'" \
    || fail "cannot mark Core's database in agora-e2e-core-db-1"

  log "start the fixtures container (Core's tools image, $DIR/tests/e2e/fixtures mounted)"
  # The secret goes through the environment, never the command line (ps shows
  # argv); a subshell, since VAR=x before a function leaks on macOS /bin/sh.
  (
    CORE_ACCESS_TOKEN_SECRET=$secret
    export CORE_ACCESS_TOKEN_SECRET
    dc run -d --no-deps --name "$FIXTURES" \
      -v "$DIR/tests/e2e/fixtures:/workspace/core/backend/e2e:ro" \
      -e CORE_ACCESS_TOKEN_SECRET \
      -e E2E_RUN_ID="$run_id" \
      core-seed-dev sleep infinity > /dev/null
  )
  docker exec "$FIXTURES" sh /usr/local/bin/with-secrets.sh pnpm prisma:generate > "$BASE/fixtures.log" 2>&1 \
    || fail "prisma generate failed in the fixtures container; see $BASE/fixtures.log"
  printf '{}' | docker exec -i "$FIXTURES" sh /usr/local/bin/with-secrets.sh pnpm --silent exec tsx e2e/fixture.ts > /dev/null \
    || fail "the fixtures container cannot reset Core's database; run: printf '{}' | docker exec -i $FIXTURES sh /usr/local/bin/with-secrets.sh pnpm exec tsx e2e/fixture.ts"

  cat >> "$STATE" <<EOF
E2E_BASE_URL=$URL
E2E_CA=$DIR/infra/certs/cert.pem
E2E_FIXTURES=$FIXTURES
E2E_SUPERUSER_ID=$superuser_id
EOF
  log "stack is up; settings in $STATE"
}

down() {
  if [ -n "$(docker ps -aq --filter "name=^$FIXTURES\$")" ]; then
    docker rm -f "$FIXTURES" > /dev/null
  fi
  [ -d "$DIR" ] || { echo "nothing to remove: $DIR does not exist"; return 0; }
  log "remove the agora-e2e containers and volumes"
  (cd "$DIR" && make clean-volumes)
  [ -z "$(docker ps -aq --filter label=com.docker.compose.project=agora-e2e)" ] \
    || fail "containers of project agora-e2e are left; see docker ps -a"
  log "remove the clone (containers leave root-owned files, so as root)"
  docker run --rm -v "$BASE:/w" alpine:3.24 rm -rf /w/agora-e2e
  rm -f "$STATE"
  [ ! -e "$DIR" ] || fail "$DIR is still there"
  log "removed"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) fail "usage: sh tests/e2e/stack.sh up|down" ;;
esac
