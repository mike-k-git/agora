#!/bin/sh
# Checks, on the running dev stack, that the VMS database passwords reach
# vms-db, vms-migrate and vms from Vault and from nowhere else. Run with
# `make test-vault` after `make dev-detach`.
#
#   1. no password or database URL in the three containers' configuration,
#      and the same check does flag a container that still gets one
#   2. vms answers /health, which runs SELECT 1 as the app user
#   3. the rendered file is in memory (tmpfs), and each container mounts only
#      its own
#   4. a secret_id logs in once; the token reads its own service's secret and
#      is refused another service's
#   5. Vault's audit log records this run's read, and never a value
set -eu

PROJECT=${COMPOSE_PROJECT_NAME:-agora}
# Only audit lines written by this run count (step 4 reads secret/vms/db)
START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
VAULT="$PROJECT-vault-1"
PW_FILE=${OPERATOR_PW_FILE:-infra/vault/operator.pw}
SERVICES="vms-db vms-migrate vms"
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
die() { printf 'ERROR %s\n' "$1" >&2; exit 1; }
# count <grep args>: matching lines of stdin; 0 when none, error otherwise
count() {
  if n=$(grep -c "$@"); then
    printf '%s' "$n"
  else
    rc=$?
    [ "$rc" -eq 1 ] || die "grep failed ($rc)"
    printf 0
  fi
}

docker inspect "$PROJECT-vms-1" >/dev/null 2>&1 || die "$PROJECT-vms-1 does not exist: run 'make dev-detach' first."
[ -s "$PW_FILE" ] || die "$PW_FILE is missing: run 'make vault-init'."

# secret_env <container>: the names of configured variables that hold a
# password or a database URL
secret_env() {
  docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' \
    | cut -d= -f1 | grep -E 'PASSWORD|DATABASE_URL'
}

# 1. configuration
for s in $SERVICES; do
  if names=$(secret_env "$PROJECT-$s-1"); then
    bad "$s is configured with $(echo "$names" | tr '\n' ' ')"
  else
    rc=$?
    [ "$rc" -eq 1 ] || die "grep failed ($rc) on the configuration of $s"
    pass "$s has no password or database URL in its configuration"
  fi
done
# Guard against a check that can never fail: core-backend still gets its
# DATABASE_URL from compose until its own migration.
if secret_env "$PROJECT-core-backend-1" >/dev/null; then
  pass "the same check flags core-backend, which still gets DATABASE_URL from compose"
else
  bad "the configuration check found nothing in core-backend either: it proves nothing"
fi

# 2. the app logs in to its database with what Vault gave it
if health=$(docker exec "$PROJECT-vms-1" python -c \
  "import urllib.request; print(urllib.request.urlopen('http://localhost:8000/health', timeout=5).read().decode())" 2>&1); then
  case $health in
    *'"status":"ok"'*) pass "vms /health runs SELECT 1 as the app user" ;;
    *) bad "vms /health answered: $health" ;;
  esac
else
  bad "vms /health failed: $health"
fi

# 3. in memory, one volume per container
for s in $SERVICES; do
  c="$PROJECT-$s-1"
  if [ "$s" = vms-migrate ]; then c="$PROJECT-vms-migrate-vault-1"; fi
  if docker exec "$c" sh -c 'grep -q " /run/vault tmpfs " /proc/mounts'; then
    pass "$s: /run/vault is a tmpfs"
  else
    bad "$s: /run/vault is not a tmpfs"
  fi
  mounts=$(docker inspect "$PROJECT-$s-1" --format '{{range .Mounts}}{{println .Name}}{{end}}' | count -- '-secrets$')
  if [ "$mounts" = 1 ]; then
    pass "$s mounts exactly one secrets volume"
  else
    bad "$s mounts $mounts secrets volumes"
  fi
done

# 4. a secret_id logs in once, and its token reads only its own service
VAULT_TOKEN=$(printf '%s' "$(cat "$PW_FILE")" \
  | docker exec -i "$VAULT" vault write -field=token auth/userpass/login/operator password=- 2>/dev/null) \
  || die "the operator login was refused"
export VAULT_TOKEN
trap 'docker exec -e VAULT_TOKEN "$VAULT" vault token revoke -self >/dev/null 2>&1 || true' EXIT
role_id=$(docker exec -e VAULT_TOKEN "$VAULT" vault read -field=role_id auth/approle/role/vms/role-id)
secret_id=$(docker exec -e VAULT_TOKEN "$VAULT" vault write -f -field=secret_id auth/approle/role/vms/secret-id)
login() {
  printf '%s' "$secret_id" | docker exec -i "$VAULT" vault write -field=token auth/approle/login \
    role_id="$role_id" secret_id=- 2>&1
}
if vms_token=$(login); then
  pass "a new vms secret_id logs in"
  if second=$(login); then
    bad "the same secret_id logged in a second time"
  else
    case $second in
      *"invalid"*) pass "the same secret_id is refused the second time" ;;
      *) bad "second login failed for another reason: $second" ;;
    esac
  fi
  if VAULT_TOKEN=$vms_token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret vms/db >/dev/null 2>&1; then
    pass "the vms token reads secret/vms/db"
  else
    bad "the vms token cannot read its own secret/vms/db"
  fi
  if denied=$(VAULT_TOKEN=$vms_token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret vms-db/db 2>&1); then
    bad "the vms token read secret/vms-db/db"
  else
    case $denied in
      *"permission denied"*) pass "the vms token is refused secret/vms-db/db (permission denied)" ;;
      *) bad "reading secret/vms-db/db failed for another reason: $denied" ;;
    esac
  fi
  VAULT_TOKEN=$vms_token docker exec -e VAULT_TOKEN "$VAULT" vault token revoke -self >/dev/null 2>&1 || true
else
  bad "a new vms secret_id did not log in: $vms_token"
fi

# 5. the audit log (Vault's stdout, shipped to Elasticsearch by Filebeat)
APP=$(docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret -field=app_password vms/db)
[ -n "$APP" ] || die "could not read the app password to compare with the log"
log=$(docker logs --since "$START" "$VAULT" 2>&1)
reads=$(printf '%s\n' "$log" | count '"path":"secret/data/vms/db"')
if [ "$reads" -gt 0 ]; then
  pass "the audit log records this run's read of secret/data/vms/db ($reads lines)"
else
  bad "the audit log has no read of secret/data/vms/db since $START"
fi
all=$(docker logs "$VAULT" 2>&1)
# Guard: the same search finds the password where it is meant to be
rendered=$(docker exec "$PROJECT-vms-1" cat /run/vault/env | count -F "$APP")
if [ "$rendered" -gt 0 ]; then
  pass "the same search finds the password in vms's rendered file"
else
  bad "the search does not find the password even in vms's rendered file: it proves nothing"
fi
plain=$(printf '%s\n' "$all" | count -F "$APP")
if [ "$plain" = 0 ]; then
  pass "the audit log never holds the password itself (values are HMAC-hashed)"
else
  bad "the audit log holds the app password in $plain lines"
fi

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else echo "RESULT: $fails failed" >&2; exit 1; fi
