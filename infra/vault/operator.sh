#!/bin/sh
# Runs before every start of a service that reads its secrets from Vault.
#
#   operator.sh dev    secrets from the env file (.env.dev), as before Vault
#   operator.sh prod   secrets generated here, never written to disk
#
# 1. Logs in as the operator (userpass, created by setup.sh).
# 2. Writes each service's secrets to secret/<service>/db. A value already in
#    Vault is never changed: a different one stops with an error, because the
#    database still holds the old password.
# 3. Issues each service's agent a role_id and a fresh secret_id (one use,
#    10 minutes) under $RUN_DIR/<service>/, mounted into that agent only.
#
# Environment:
#   VAULT_CONTAINER    id of the running, unsealed Vault container (required)
#   OPERATOR_PASSWORD  the operator password; else dev reads $OPERATOR_PW_FILE
#                      and prod asks for it on the terminal
#   ENV_FILE           dev only, default .env.dev
#   OPERATOR_PW_FILE   default infra/vault/operator.pw
#   RUN_DIR            default infra/vault/run
#
# Values pass through pipes and environment variables, never through command
# lines, which other users of the machine can list.
set -eu

MODE=${1:-}
ENV_FILE=${ENV_FILE:-.env.dev}
OPERATOR_PW_FILE=${OPERATOR_PW_FILE:-infra/vault/operator.pw}
RUN_DIR=${RUN_DIR:-infra/vault/run}
SERVICES="vms-db vms-migrate vms core-db core-migrate core-backend core-seed-dev core-test-db core-db-test"

fail() { printf '\033[31m >> %s\033[0m\n' "$*" >&2; exit 1; }
note() { printf '\033[34m >> %s\033[0m\n' "$*"; }
done_msg() { printf '\033[32m >> %s\033[0m\n' "$*"; }

case $MODE in
  dev | prod) ;;
  *) fail "usage: operator.sh dev|prod" ;;
esac
[ -n "${VAULT_CONTAINER:-}" ] || fail "VAULT_CONTAINER is unset: start Vault first ('make dev-detach' or 'make prod' do it)."
command -v jq >/dev/null 2>&1 || fail "jq is required to write the secrets into Vault."
command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to write the secrets into Vault."

# vault <args>: the Vault CLI in the container, with the operator token taken
# from this process's environment (-e VAULT_TOKEN carries no value); each
# request gives up after 10 s instead of hanging the start
export VAULT_CLIENT_TIMEOUT=10s
vault() { docker exec -i -e VAULT_TOKEN -e VAULT_CLIENT_TIMEOUT "$VAULT_CONTAINER" vault "$@"; }

docker exec "$VAULT_CONTAINER" vault status >/dev/null 2>&1 \
  || fail "Vault is sealed or not reachable. Dev: 'make dev-detach' unseals it; prod: 'make vault-unseal-prod'."

# --- operator password ---------------------------------------------------------
if [ -z "${OPERATOR_PASSWORD:-}" ]; then
  if [ "$MODE" = dev ]; then
    [ -s "$OPERATOR_PW_FILE" ] \
      || fail "$OPERATOR_PW_FILE is missing: this dev Vault was set up before the operator login existed. Run 'make vault-reset', then 'make vault-init'."
    OPERATOR_PASSWORD=$(cat "$OPERATOR_PW_FILE")
  else
    [ -t 0 ] || fail "The prod operator password is asked on a terminal; none is attached."
    # Echo goes off before the prompt shows, and comes back on every way out.
    trap 'stty echo 2>/dev/null' EXIT
    trap 'stty echo 2>/dev/null; printf "\n" >&2; exit 130' INT TERM
    stty -echo || fail "Could not turn the terminal echo off; the password is not asked."
    printf 'Vault operator password: ' >&2
    OPERATOR_PASSWORD=
    read -r OPERATOR_PASSWORD || :
    stty echo
    trap - EXIT INT TERM
    printf '\n' >&2
  fi
fi
[ -n "$OPERATOR_PASSWORD" ] || fail "The operator password is empty."

VAULT_TOKEN=$(printf '%s' "$OPERATOR_PASSWORD" \
  | docker exec -i -e VAULT_CLIENT_TIMEOUT "$VAULT_CONTAINER" vault write -field=token auth/userpass/login/operator password=- 2>/dev/null) \
  || fail "The operator login was refused. Dev: run 'make vault-reset', then 'make vault-init'. Prod: check the password printed by 'make vault-init-prod'."
[ -n "$VAULT_TOKEN" ] || fail "The operator login returned no token."
export VAULT_TOKEN
unset OPERATOR_PASSWORD
trap 'vault token revoke -self >/dev/null 2>&1' EXIT

# --- values -------------------------------------------------------------------
# safe <name> <value>: usable unquoted in a URL, an env file and a shell
safe() {
  case $2 in
    '') fail "$1 is empty. Dev: run 'make init', which generates it in $ENV_FILE." ;;
    *[!A-Za-z0-9._~-]*) fail "$1 holds characters that need quoting in a URL; use letters, digits and . _ ~ - only." ;;
  esac
}

# current <path>: the secret's data as JSON, {} when the path has none
current() {
  if out=$(vault kv get -mount=secret -format=json "$1" 2>/dev/null); then
    printf '%s' "$out" | jq -ce '.data.data' || fail "Could not parse the secret at secret/$1."
  else
    rc=$?
    [ "$rc" -eq 2 ] || fail "Could not read secret/$1 (vault exited $rc)."
    printf '{}'
  fi
}

new_password() {
  value=$(openssl rand -hex 24) || fail "OpenSSL could not generate random bytes."
  [ ${#value} -eq 48 ] || fail "OpenSSL returned a password of the wrong length."
  printf '%s' "$value"
}

env_value() {
  grep "^$1=" "$ENV_FILE" | head -n 1 | cut -d= -f2-
}

if [ "$MODE" = dev ]; then
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE does not exist. Copy it from .env.example, then run 'make init'."
  OWNER=$(env_value VMS_DB_PASSWORD)
  APP=$(env_value VMS_APP_DB_PASSWORD)
  CORE=$(env_value CORE_DB_PASSWORD)
  CORE_TEST=$(env_value CORE_TEST_DB_PASSWORD)
else
  # The database's own secret is the reference: a value already there is kept.
  db=$(current vms-db/db)
  OWNER=$(printf '%s' "$db" | jq -r '.owner_password // empty')
  APP=$(printf '%s' "$db" | jq -r '.app_password // empty')
  core=$(current core-db/db)
  CORE=$(printf '%s' "$core" | jq -r '.owner_password // empty')
  core_test=$(current core-test-db/db)
  CORE_TEST=$(printf '%s' "$core_test" | jq -r '.password // empty')
  [ -n "$OWNER" ] || OWNER=$(new_password)
  [ -n "$APP" ] || APP=$(new_password)
  [ -n "$CORE" ] || CORE=$(new_password)
  [ -n "$CORE_TEST" ] || CORE_TEST=$(new_password)
fi
safe VMS_DB_PASSWORD "$OWNER"
safe VMS_APP_DB_PASSWORD "$APP"
safe CORE_DB_PASSWORD "$CORE"
safe CORE_TEST_DB_PASSWORD "$CORE_TEST"
export OWNER APP CORE CORE_TEST

# want <service>: the keys that service's agent renders
want() {
  case $1 in
    vms-db) jq -cn '{owner_password: env.OWNER, app_password: env.APP}' ;;
    vms-migrate) jq -cn '{owner_password: env.OWNER}' ;;
    # Dev also runs the tests and the migration check from the vms container,
    # on the _test and _check databases, as the owner.
    vms)
      if [ "$MODE" = dev ]; then
        jq -cn '{app_password: env.APP, owner_password: env.OWNER}'
      else
        jq -cn '{app_password: env.APP}'
      fi
      ;;
    # Core has one database user, the owner. core-seed-dev runs in dev only.
    core-db | core-migrate | core-backend | core-seed-dev) jq -cn '{owner_password: env.CORE}' ;;
    # The database of `make test-core-db`, on tmpfs, recreated by each run
    core-test-db | core-db-test) jq -cn '{password: env.CORE_TEST}' ;;
  esac
}

# --- write --------------------------------------------------------------------
for service in $SERVICES; do
  path="$service/db"
  CUR=$(current "$path")
  WANT=$(want "$service")
  export CUR WANT
  differ=$(jq -rn '(env.CUR | fromjson) as $c | env.WANT | fromjson | to_entries[]
    | select($c[.key] != null and $c[.key] != .value) | .key')
  if [ -n "$differ" ]; then
    fail "secret/$path already holds other values for: $(echo "$differ" | tr '\n' ' ')Nothing was changed. The database keeps the password it was created with: find which one it is before changing either side."
  fi
  missing=$(jq -rn '(env.CUR | fromjson) as $c | env.WANT | fromjson | keys[]
    | select($c[.] == null)')
  if [ -z "$missing" ]; then
    note "secret/$path is up to date"
  else
    jq -cn '(env.CUR | fromjson) + (env.WANT | fromjson)' \
      | vault kv put -mount=secret "$path" - >/dev/null \
      || fail "Could not write secret/$path."
    done_msg "wrote $(echo "$missing" | tr '\n' ' ')to secret/$path"
  fi
done
unset CUR WANT OWNER APP CORE CORE_TEST

# --- issue --------------------------------------------------------------------
umask 077
mkdir -p "$RUN_DIR"
for service in $SERVICES; do
  dir="$RUN_DIR/$service"
  mkdir -p "$dir"
  role_id=$(vault read -field=role_id "auth/approle/role/$service/role-id") \
    || fail "Could not read the role_id of $service. A Vault set up before $service had a login of its own has none: dev 'make init', 'make vault-reset', then 'make vault-init'; prod: README.md, Vault, 'Prod'."
  secret_id=$(vault write -f -field=secret_id "auth/approle/role/$service/secret-id") \
    || fail "Could not issue a secret_id for $service."
  if [ -z "$role_id" ] || [ -z "$secret_id" ]; then
    fail "Vault returned an empty login for $service."
  fi
  printf '%s' "$role_id" >"$dir/role_id.tmp"
  printf '%s' "$secret_id" >"$dir/secret_id.tmp"
  mv "$dir/role_id.tmp" "$dir/role_id"
  mv "$dir/secret_id.tmp" "$dir/secret_id"
done
done_msg "issued a single-use Vault login to the agents of: $SERVICES"
