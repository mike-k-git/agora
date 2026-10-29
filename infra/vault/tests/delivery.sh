#!/bin/sh
# Checks, on the running dev stack, that the VMS and Core database passwords
# reach their containers from Vault and from nowhere else. Run with
# `make test-vault` after `make dev-detach`.
#
#   1. no database password or URL in the containers' configuration, and the
#      same check does flag a container that gets one
#   2. vms answers /health (SELECT 1 as the app user) and core-backend /ready
#      (a query on Core's database)
#   3. the rendered file is in memory (tmpfs), and each container mounts only
#      its own; core-backend's belongs to uid 100, the prod image's user
#   4. a secret_id logs in once; the token reads its own service's secret and
#      is refused another service's
#   5. Vault's audit log records this run's read, and never a value
set -eu

PROJECT=${COMPOSE_PROJECT_NAME:-agora}
# Only audit lines written by this run count (step 4 reads secret/vms/db)
START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
VAULT="$PROJECT-vault-1"
PW_FILE=${OPERATOR_PW_FILE:-infra/vault/operator.pw}
SERVICES="vms-db vms-migrate vms core-db core-migrate core-backend core-seed-dev"
# Containers that ran once and stopped: their agent's mount is checked instead
ONE_SHOT="vms-migrate core-migrate core-seed-dev"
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

for s in $SERVICES; do
  docker inspect "$PROJECT-$s-1" >/dev/null 2>&1 || die "$PROJECT-$s-1 does not exist: run 'make dev-detach' first."
done
[ -s "$PW_FILE" ] || die "$PW_FILE is missing: run 'make vault-init'."

# secret_env <container>: the names of configured variables that hold a
# database password or URL. Other secrets (SMTP_PASSWORD, the signing keys,
# DEV_SUPERUSER_PASSWORD) move to Vault in later steps of #108.
secret_env() {
  docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' \
    | cut -d= -f1 | grep -E 'DB_PASSWORD|POSTGRES_PASSWORD|DATABASE_URL'
}

# 1. configuration
for s in $SERVICES; do
  if names=$(secret_env "$PROJECT-$s-1"); then
    bad "$s is configured with $(echo "$names" | tr '\n' ' ')"
  else
    rc=$?
    [ "$rc" -eq 1 ] || die "grep failed ($rc) on the configuration of $s"
    pass "$s has no database password or URL in its configuration"
  fi
done
# Guard against a check that can never fail: a container created (never
# started) with a database URL in its configuration
probe="$PROJECT-delivery-probe-$$"
docker create --name "$probe" -e DATABASE_URL=postgresql://probe hashicorp/vault:2.1.1 >/dev/null \
  || die "could not create the probe container $probe"
if secret_env "$probe" >/dev/null; then
  pass "the same check flags a container configured with DATABASE_URL"
else
  bad "the configuration check found nothing in a container configured with DATABASE_URL: it proves nothing"
fi
docker rm "$probe" >/dev/null || die "could not remove the probe container $probe"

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
if ready=$(docker exec "$PROJECT-core-backend-1" node -e \
  "fetch('http://localhost:3000/ready').then(async r => { console.log(r.status); if (!r.ok) process.exit(1) }).catch(e => { console.log(String(e)); process.exit(1) })" 2>&1); then
  pass "core-backend /ready reaches Core's database"
else
  bad "core-backend /ready failed: $ready"
fi

# 3. in memory, one volume per container
for s in $SERVICES; do
  c="$PROJECT-$s-1"
  case " $ONE_SHOT " in *" $s "*) c="$PROJECT-$s-vault-1" ;; esac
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
owner=$(docker exec "$PROJECT-core-backend-vault-1" stat -c '%u:%g %a' /run/vault/env) \
  || die "could not read the owner of core-backend's rendered file"
if [ "$owner" = "100:101 600" ]; then
  pass "core-backend's rendered file belongs to uid 100 / gid 101, mode 600"
else
  bad "core-backend's rendered file is $owner, expected 100:101 600"
fi

# 4. a secret_id logs in once, and its token reads only its own service
VAULT_TOKEN=$(printf '%s' "$(cat "$PW_FILE")" \
  | docker exec -i "$VAULT" vault write -field=token auth/userpass/login/operator password=- 2>/dev/null) \
  || die "the operator login was refused"
export VAULT_TOKEN
trap 'docker exec -e VAULT_TOKEN "$VAULT" vault token revoke -self >/dev/null 2>&1 || true' EXIT
# scoped <service> <secret path of another service>
scoped() {
  role_id=$(docker exec -e VAULT_TOKEN "$VAULT" vault read -field=role_id "auth/approle/role/$1/role-id") \
    || die "could not read the role_id of $1"
  secret_id=$(docker exec -e VAULT_TOKEN "$VAULT" vault write -f -field=secret_id "auth/approle/role/$1/secret-id") \
    || die "could not issue a secret_id for $1"
  if token=$(login); then
    pass "a new $1 secret_id logs in"
    if second=$(login); then
      bad "the same $1 secret_id logged in a second time"
    else
      case $second in
        *"invalid"*) pass "the same $1 secret_id is refused the second time" ;;
        *) bad "second $1 login failed for another reason: $second" ;;
      esac
    fi
    if VAULT_TOKEN=$token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret "$1/db" >/dev/null 2>&1; then
      pass "the $1 token reads secret/$1/db"
    else
      bad "the $1 token cannot read its own secret/$1/db"
    fi
    if denied=$(VAULT_TOKEN=$token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret "$2" 2>&1); then
      bad "the $1 token read secret/$2"
    else
      case $denied in
        *"permission denied"*) pass "the $1 token is refused secret/$2 (permission denied)" ;;
        *) bad "reading secret/$2 failed for another reason: $denied" ;;
      esac
    fi
    VAULT_TOKEN=$token docker exec -e VAULT_TOKEN "$VAULT" vault token revoke -self >/dev/null 2>&1 || true
  else
    bad "a new $1 secret_id did not log in: $token"
  fi
}
login() {
  printf '%s' "$secret_id" | docker exec -i "$VAULT" vault write -field=token auth/approle/login \
    role_id="$role_id" secret_id=- 2>&1
}
scoped vms vms-db/db
scoped core-backend vms/db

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
