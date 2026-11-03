#!/bin/sh
# Checks, on the running dev stack, that the secrets (database passwords,
# token and signing keys, the wallet key) reach their containers from Vault
# and from nowhere else. Run with `make test-vault` after `make dev-detach`.
#
#   1. no secret in the containers' configuration, and the same check does
#      flag a container that gets one
#   2. vms answers /health (SELECT 1 as the app user), core-backend /ready
#      (a query on Core's database), core-frontend /login; the running
#      processes hold the values Vault rendered
#   3. the rendered file is in memory (tmpfs), and each container mounts only
#      its own; core-backend's belongs to uid 100, core-frontend's to uid 1001
#      (the prod images' users), anvil-deployer's to uid 1000, the ELK
#      services' to uid 1000 / gid 0 (their images' user); another uid is
#      refused
#   4. a secret_id logs in once; the token reads its own service's secret and
#      is refused another service's
#   5. Vault's audit log records this run's read, and never a value
set -eu

PROJECT=${COMPOSE_PROJECT_NAME:-agora}
# Only audit lines written by this run count (step 4 reads secret/vms/db)
START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
VAULT="$PROJECT-vault-1"
PW_FILE=${OPERATOR_PW_FILE:-infra/vault/operator.pw}
SERVICES="vms-db vms-migrate vms core-db core-migrate core-backend core-frontend core-seed-dev anvil-deployer elasticsearch kibana logstash elasticsearch-setup"
# Containers that ran once and stopped: their agent's mount is checked instead
ONE_SHOT="vms-migrate core-migrate core-seed-dev anvil-deployer elasticsearch-setup"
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
# secret
SECRET_NAMES='DB_PASSWORD|POSTGRES_PASSWORD|DATABASE_URL|PRIVATE_KEY|ACCESS_TOKEN_SECRET|JWT_SECRET|SMTP_PASSWORD|SUPERUSER_PASSWORD|ELASTIC_PASSWORD|ELASTICSEARCH_PASSWORD|KIBANA_SYSTEM_PASSWORD|KIBANA_ADMIN_PASSWORD|LOGSTASH_ES_PASSWORD'
secret_env() {
  docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' \
    | cut -d= -f1 | grep -E "$SECRET_NAMES"
}

# 1. configuration
for s in $SERVICES; do
  if names=$(secret_env "$PROJECT-$s-1"); then
    bad "$s is configured with $(echo "$names" | tr '\n' ' ')"
  else
    rc=$?
    [ "$rc" -eq 1 ] || die "grep failed ($rc) on the configuration of $s"
    pass "$s has no secret in its configuration"
  fi
done
# Guard against a check that can never fail: a container created (never
# started) with one secret of each kind in its configuration
PROBE_NAMES="DATABASE_URL VMS_SERVICE_PRIVATE_KEY_BASE64 ANCHOR_WALLET_PRIVATE_KEY CORE_ACCESS_TOKEN_SECRET JWT_SECRET SMTP_PASSWORD DEV_SUPERUSER_PASSWORD ELASTIC_PASSWORD ELASTICSEARCH_PASSWORD KIBANA_ADMIN_PASSWORD LOGSTASH_ES_PASSWORD"
probe="$PROJECT-delivery-probe-$$"
set --
for n in $PROBE_NAMES; do set -- "$@" -e "$n=probe"; done
docker create --name "$probe" "$@" hashicorp/vault:2.1.1 >/dev/null \
  || die "could not create the probe container $probe"
flagged=$(secret_env "$probe" | count -x -E "$(echo "$PROBE_NAMES" | tr ' ' '|')")
if [ "$flagged" = 11 ]; then
  pass "the same check flags each of the 11 secrets in a probe container"
else
  bad "the configuration check flagged $flagged of the 11 secrets in a probe container: it proves nothing for the others"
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
if login=$(docker exec "$PROJECT-core-frontend-1" node -e \
  "fetch('http://127.0.0.1:3000/login').then(r => { console.log(r.status); if (!r.ok) process.exit(1) }).catch(e => { console.log(String(e)); process.exit(1) })" 2>&1); then
  pass "core-frontend serves /login"
else
  bad "core-frontend /login failed: $login"
fi
# in_process <service> <variable>: the variable is in the environment of the
# container's main process (the wrapper ran and exec'd it) and equals the
# rendered file's
in_process() {
  running=$(docker exec "$PROJECT-$1-1" sh -c "tr '\\0' '\\n' </proc/1/environ" | grep "^$2=" | cut -d= -f2-) || running=
  rendered=$(docker exec "$PROJECT-$1-1" sh -c ". /run/vault/env && printf '%s' \"\$$2\"") || rendered=
  if [ -n "$running" ] && [ "$running" = "$rendered" ]; then
    pass "$1's process holds $2 from its rendered file"
  else
    bad "$1's process does not hold $2 from its rendered file"
  fi
}
in_process core-backend CORE_ACCESS_TOKEN_SECRET
in_process core-backend VMS_SERVICE_PRIVATE_KEY_BASE64
in_process core-frontend JWT_SECRET
in_process vms ANCHOR_WALLET_PRIVATE_KEY
# Elasticsearch and Kibana run under tini (process 1), which starts the
# wrapper: their main process is not process 1, so only Logstash is read here.
in_process logstash LOGSTASH_ES_PASSWORD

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
# owned <service> <uid:gid> <another uid>: the rendered file's owner, read by
# that uid and refused to another
owned() {
  owner=$(docker exec "$PROJECT-$1-vault-1" stat -c '%u:%g %a' /run/vault/env) \
    || die "could not read the owner of $1's rendered file"
  if [ "$owner" = "$2 600" ]; then
    pass "$1's rendered file belongs to $2, mode 600"
  else
    bad "$1's rendered file is $owner, expected $2 600"
  fi
  if docker exec -u "$2" "$PROJECT-$1-vault-1" test -r /run/vault/env; then
    pass "uid ${2%%:*} reads $1's rendered file"
  else
    bad "uid ${2%%:*} cannot read $1's rendered file"
  fi
  if docker exec -u "$3" "$PROJECT-$1-vault-1" test -r /run/vault/env; then
    bad "uid $3 reads $1's rendered file"
  else
    pass "uid $3 is refused $1's rendered file"
  fi
}
owned core-backend 100:101 1001
owned core-frontend 1001:1001 100
owned anvil-deployer 1000:1000 100
owned elasticsearch 1000:0 100
owned elasticsearch-setup 1000:0 100

# 4. a secret_id logs in once, and its token reads only its own service
VAULT_TOKEN=$(printf '%s' "$(cat "$PW_FILE")" \
  | docker exec -i "$VAULT" vault write -field=token auth/userpass/login/operator password=- 2>/dev/null) \
  || die "the operator login was refused"
export VAULT_TOKEN
trap 'docker exec -e VAULT_TOKEN "$VAULT" vault token revoke -self >/dev/null 2>&1 || true' EXIT
# scoped <service> <its own secret path> <secret path of another service>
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
    if VAULT_TOKEN=$token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret "$2" >/dev/null 2>&1; then
      pass "the $1 token reads secret/$2"
    else
      bad "the $1 token cannot read its own secret/$2"
    fi
    if denied=$(VAULT_TOKEN=$token docker exec -e VAULT_TOKEN "$VAULT" vault kv get -mount=secret "$3" 2>&1); then
      bad "the $1 token read secret/$3"
    else
      case $denied in
        *"permission denied"*) pass "the $1 token is refused secret/$3 (permission denied)" ;;
        *) bad "reading secret/$3 failed for another reason: $denied" ;;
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
scoped vms vms/db vms-db/db
scoped vms vms/app core-backend/app
scoped core-backend core-backend/app vms/app
scoped core-frontend core-frontend/app core-backend/app
# Kibana and Logstash hold one password each, never the setup's four
scoped kibana kibana/app elasticsearch-setup/app
scoped logstash logstash/app elasticsearch/app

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
