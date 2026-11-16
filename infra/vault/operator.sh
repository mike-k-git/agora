#!/bin/sh
# Runs before every start of a service that reads its secrets from Vault.
#
#   operator.sh dev    secrets from the env file (.env.dev), as before Vault
#   operator.sh prod   secrets generated here, never written to disk, or
#                      typed by the operator when only they know the value
#   operator.sh readers <NAME>
#                      the containers to recreate after NAME is rotated
#
# 1. Logs in as the operator (userpass, created by setup.sh).
# 2. Writes each service's database secrets to secret/<service>/db. A value
#    already in Vault is never changed: a different one stops with an error,
#    because the database still holds the old password.
# 3. Writes the other secrets (token keys, SMTP and wallet keys, the ELK
#    passwords) to secret/<service>/app. Dev: Vault follows the env file. Prod: a value in
#    Vault is kept, a missing one is generated or asked; the public halves of
#    the signing keys go to $KEYS_PROD_DIR, checked against Vault each time.
# 4. Issues each service's agent a role_id and a fresh secret_id (one use,
#    10 minutes) under $RUN_DIR/<service>/, mounted into that agent only.
#
# Environment:
#   VAULT_CONTAINER    id of the running, unsealed Vault container (required)
#   OPERATOR_PASSWORD  the operator password; else dev reads $OPERATOR_PW_FILE
#                      and prod asks for it on the terminal
#   SMTP_PASSWORD, ANCHOR_WALLET_PRIVATE_KEY, KIBANA_ADMIN_PASSWORD
#                      prod: used when Vault has none yet and no terminal is
#                      attached (CI); else asked on the terminal
#   ROTATE             prod: the one value to replace (make vault-rotate-prod)
#   ENV_FILE           default .env.dev (dev), .env.prod (prod)
#   KEYS_PROD_DIR      default infra/keys/prod
#   OPERATOR_PW_FILE   default infra/vault/operator.pw
#   RUN_DIR            default infra/vault/run
#
# Values pass through pipes and environment variables, never through command
# lines, which other users of the machine can list.
set -eu

MODE=${1:-}
case $MODE in
  prod) ENV_FILE=${ENV_FILE:-.env.prod} ;;
  *) ENV_FILE=${ENV_FILE:-.env.dev} ;;
esac
KEYS_PROD_DIR=${KEYS_PROD_DIR:-infra/keys/prod}
OPERATOR_PW_FILE=${OPERATOR_PW_FILE:-infra/vault/operator.pw}
RUN_DIR=${RUN_DIR:-infra/vault/run}
ROTATE=${ROTATE:-}
# The services with a database secret, and every service with an agent
DB_SERVICES="vms-db vms-migrate vms core-db core-migrate core-backend core-seed-dev core-test-db core-db-test"
SERVICES="$DB_SERVICES core-frontend anvil-deployer elasticsearch kibana logstash elasticsearch-setup"

fail() { printf '\033[31m >> %s\033[0m\n' "$*" >&2; exit 1; }
note() { printf '\033[34m >> %s\033[0m\n' "$*"; }
done_msg() { printf '\033[32m >> %s\033[0m\n' "$*"; }

# readers <NAME>: the containers that read NAME, agent first; fails for a
# value that a plain replace would break
readers() {
  case $1 in
    SMTP_PASSWORD | CORE_ACCESS_TOKEN_SECRET) echo "core-backend-vault core-backend" ;;
    # VMS reads the public half from $KEYS_PROD_DIR at its start
    VMS_USER_PRIVATE_KEY_BASE64 | VMS_SERVICE_PRIVATE_KEY_BASE64 | VMS_ERASURE_PRIVATE_KEY_BASE64)
      echo "core-backend-vault core-backend vms" ;;
    JWT_SECRET) echo "core-frontend-vault core-frontend" ;;
    # elasticsearch-setup sets the password in Elasticsearch at each run
    KIBANA_ADMIN_PASSWORD) echo "elasticsearch-setup-vault elasticsearch-setup" ;;
    ELASTIC_PASSWORD | KIBANA_SYSTEM_PASSWORD | LOGSTASH_ES_PASSWORD)
      fail "$1 is not rotated by this command: see infra/elk/README.md, Access." ;;
    ANCHOR_WALLET_PRIVATE_KEY)
      fail "ANCHOR_WALLET_PRIVATE_KEY is not rotated by this command: the anchor contract accepts writes only from the wallet that deployed it (infra/anvil/src/Anchors.sol), so a new key needs a new contract first. See README.md, Vault, 'Rotating a value'." ;;
    *_DB_PASSWORD)
      fail "$1 is not rotated by this command: the database keeps the old password until it is changed there too. See README.md, Vault, 'Rotating a value'." ;;
    *) fail "Unknown value '$1'. Rotatable: SMTP_PASSWORD JWT_SECRET CORE_ACCESS_TOKEN_SECRET VMS_USER_PRIVATE_KEY_BASE64 VMS_SERVICE_PRIVATE_KEY_BASE64 VMS_ERASURE_PRIVATE_KEY_BASE64 KIBANA_ADMIN_PASSWORD." ;;
  esac
}

case $MODE in
  dev | prod) ;;
  readers) readers "${2:-}"; exit 0 ;;
  *) fail "usage: operator.sh dev|prod|readers <NAME>" ;;
esac
if [ -n "$ROTATE" ]; then
  [ "$MODE" = prod ] || fail "ROTATE is for prod. Dev: change the value in $ENV_FILE and run 'make dev-detach'."
  readers "$ROTATE" >/dev/null
fi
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
    # In dev, the vms container also runs the tests on the _test database,
    # as the owner. In prod, vms gets only the app password.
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
for service in $DB_SERVICES; do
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

# --- other secrets --------------------------------------------------------------
# field <json> <key>: one value of a secret's data, empty when absent
field() { printf '%s' "$1" | jq -r --arg k "$2" '.[$k] // empty'; }

# need <name> <value>: dev values must be in the env file, written plainly.
# Compose used to read these lines and would drop quotes, a CR or a comment;
# this script reads them as they are, so it refuses what it would misread.
need() {
  [ -n "$2" ] || fail "$1 is empty or missing in $ENV_FILE. Run 'make init', or copy its line from .env.example."
  plain "$1" "$2"
}
plain() {
  cr=$(printf '\r')
  case $2 in
    *"$cr"*) fail "$1 in $ENV_FILE ends with a CR (a Windows line ending). Save the file with LF line endings." ;;
    \"* | \'* | *" #"*) fail "$1 in $ENV_FILE has quotes or a comment. Write it as $1=value, with nothing else on the line." ;;
  esac
}

# key_var <pair>: the variable name of a signing key pair
key_var() {
  case $1 in
    user) echo VMS_USER_PRIVATE_KEY_BASE64 ;;
    service) echo VMS_SERVICE_PRIVATE_KEY_BASE64 ;;
    erasure) echo VMS_ERASURE_PRIVATE_KEY_BASE64 ;;
  esac
}

# pair <name> <private key from Vault, base64, may be empty>: prints the private
# key to keep, and leaves the public half to write in <pub>.new when the file
# is missing (or rotated). The public file and Vault must agree: VMS checks
# every token Core signs against the file.
pair() {
  pub="$KEYS_PROD_DIR/$1_pub.pem"
  replace=0
  [ "$ROTATE" != "$(key_var "$1")" ] || replace=1
  b64=$2
  [ "$replace" -eq 0 ] || b64=
  if [ -z "$b64" ]; then
    [ ! -e "$pub" ] || [ "$replace" -eq 1 ] \
      || fail "$pub exists, but Vault holds no $1 private key (a new or reset Vault?). The lost key cannot be rebuilt. Move the folder aside ('mv $KEYS_PROD_DIR $KEYS_PROD_DIR.old'), then run this again: it makes new pairs, and keeps any key Vault still has."
    pem=$(openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null) \
      || fail "OpenSSL could not generate the $1 key pair."
    b64=$(printf '%s\n' "$pem" | openssl base64 -A)
    [ -n "$b64" ] || fail "Base64 of the new $1 private key came out empty."
  fi
  derived=$(printf '%s' "$b64" | openssl base64 -d -A 2>/dev/null | openssl ec -pubout 2>/dev/null) \
    || fail "The $1 private key in Vault is not a valid EC key."
  [ -n "$derived" ] || fail "Could not derive the $1 public key."
  if [ -e "$pub" ] && [ "$replace" -eq 0 ]; then
    stored=$(openssl ec -pubin -in "$pub" -pubout 2>/dev/null) \
      || fail "$pub is not a valid EC public key."
    [ "$derived" = "$stored" ] \
      || fail "$pub does not belong to the $1 private key in Vault: VMS would reject every token Core signs with it. Find out which side changed; nothing was modified."
  else
    printf '%s\n' "$derived" >"$pub.new"
  fi
  printf '%s' "$b64"
}

# ask <names>: prod values only the operator knows, for those Vault lacks.
# Taken from the variable of the same name if set, else asked on the
# terminal as pasted NAME=value lines, hidden, ended by an empty line.
ask() {
  left=""
  for name in $1; do
    eval "given=\${$name:-}"
    if [ -n "$given" ]; then typed "$name" "$given"; else left="$left $name"; fi
  done
  [ -n "$left" ] || return 0
  [ -t 0 ] || fail "Vault has no value yet for:$left. Run this on a terminal, or set the variable(s) of the same name."
  trap 'stty echo 2>/dev/null; vault token revoke -self >/dev/null 2>&1' EXIT
  trap 'stty echo 2>/dev/null; printf "\n" >&2; exit 130' INT TERM
  stty -echo || fail "Could not turn the terminal echo off; nothing is asked."
  printf 'Vault needs:%s\nPaste NAME=value lines (hidden), then an empty line:\n' "$left" >&2
  while IFS= read -r line; do
    line=$(printf '%s' "$line" | tr -d '\r' | sed 's/[[:space:]]*$//')
    [ -n "$line" ] || break
    name=${line%%=*}
    [ "$name" != "$line" ] || { stty echo; fail "A line has no '=': nothing was stored. Run this again."; }
    case " $left " in
      *" $name "*) typed "$name" "${line#*=}" ;;
      *) stty echo; fail "'$name' is not asked here (asked:$left): nothing was stored. Run this again." ;;
    esac
  done
  stty echo
  trap 'vault token revoke -self >/dev/null 2>&1' EXIT
  trap - INT TERM
  printf '\n' >&2
  for name in $left; do
    case $name in
      SMTP_PASSWORD) [ -n "$SMTP" ] || fail "No value was given for SMTP_PASSWORD: nothing was stored." ;;
      ANCHOR_WALLET_PRIVATE_KEY) [ -n "$WALLET" ] || fail "No value was given for ANCHOR_WALLET_PRIVATE_KEY: nothing was stored." ;;
      KIBANA_ADMIN_PASSWORD) [ -n "$KADMIN" ] || fail "No value was given for KIBANA_ADMIN_PASSWORD: nothing was stored." ;;
    esac
  done
}

# typed <name> <value>: checks one value given by the operator and keeps it
typed() {
  [ -n "$2" ] || fail "$1 is empty: nothing was stored."
  case $1 in
    SMTP_PASSWORD) SMTP=$2 ;;
    ANCHOR_WALLET_PRIVATE_KEY)
      printf '%s\n' "$2" | grep -Eq '^(0x)?[0-9a-fA-F]{64}$' \
        || fail "ANCHOR_WALLET_PRIVATE_KEY must be 64 hex digits, with or without 0x: nothing was stored."
      WALLET=$2 ;;
    # The login of the Kibana page (infra/elk/README.md, Access)
    KIBANA_ADMIN_PASSWORD)
      [ ${#2} -ge 12 ] || fail "KIBANA_ADMIN_PASSWORD must have at least 12 characters: nothing was stored."
      # A tab or another control character cannot be typed on the Kibana
      # page, and setup.sh would put it raw into the JSON it sends.
      case $2 in
        *[[:cntrl:]]*) fail "KIBANA_ADMIN_PASSWORD holds a tab or another control character: nothing was stored." ;;
      esac
      KADMIN=$2 ;;
  esac
}

if [ "$MODE" = dev ]; then
  ACCESS=$(env_value CORE_ACCESS_TOKEN_SECRET)
  KEY_USER=$(env_value VMS_USER_PRIVATE_KEY_BASE64)
  KEY_SERVICE=$(env_value VMS_SERVICE_PRIVATE_KEY_BASE64)
  KEY_ERASURE=$(env_value VMS_ERASURE_PRIVATE_KEY_BASE64)
  SMTP=$(env_value SMTP_PASSWORD)
  [ -z "$SMTP" ] || plain SMTP_PASSWORD "$SMTP"
  JWT=$(env_value JWT_SECRET)
  SUPERUSER=$(env_value DEV_SUPERUSER_PASSWORD)
  WALLET=$(env_value ANCHOR_WALLET_PRIVATE_KEY)
  ELASTIC=$(env_value ELASTIC_PASSWORD)
  KSYSTEM=$(env_value KIBANA_SYSTEM_PASSWORD)
  LSWRITER=$(env_value LOGSTASH_ES_PASSWORD)
  KADMIN=$(env_value KIBANA_ADMIN_PASSWORD)
  need CORE_ACCESS_TOKEN_SECRET "$ACCESS"
  need VMS_USER_PRIVATE_KEY_BASE64 "$KEY_USER"
  need VMS_SERVICE_PRIVATE_KEY_BASE64 "$KEY_SERVICE"
  need VMS_ERASURE_PRIVATE_KEY_BASE64 "$KEY_ERASURE"
  need JWT_SECRET "$JWT"
  need DEV_SUPERUSER_PASSWORD "$SUPERUSER"
  need ANCHOR_WALLET_PRIVATE_KEY "$WALLET"
  need ELASTIC_PASSWORD "$ELASTIC"
  need KIBANA_SYSTEM_PASSWORD "$KSYSTEM"
  need LOGSTASH_ES_PASSWORD "$LSWRITER"
  need KIBANA_ADMIN_PASSWORD "$KADMIN"
  APP_SERVICES="core-backend core-frontend core-seed-dev vms anvil-deployer elasticsearch kibana logstash elasticsearch-setup"
else
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE does not exist. Copy it from .env.example first."
  for name in CORE_ACCESS_TOKEN_SECRET VMS_USER_PRIVATE_KEY_BASE64 VMS_SERVICE_PRIVATE_KEY_BASE64 VMS_ERASURE_PRIVATE_KEY_BASE64 SMTP_PASSWORD JWT_SECRET ANCHOR_WALLET_PRIVATE_KEY ELASTIC_PASSWORD KIBANA_SYSTEM_PASSWORD LOGSTASH_ES_PASSWORD KIBANA_ADMIN_PASSWORD; do
    [ -z "$(env_value "$name")" ] \
      || note "$name in $ENV_FILE is not used: prod reads it from Vault. The line can go."
  done
  backend=$(current core-backend/app)
  ACCESS=$(field "$backend" access_token_secret)
  KEY_USER=$(field "$backend" vms_user_key)
  KEY_SERVICE=$(field "$backend" vms_service_key)
  KEY_ERASURE=$(field "$backend" vms_erasure_key)
  SMTP=$(field "$backend" smtp_password)
  JWT=$(field "$(current core-frontend/app)" jwt_secret)
  WALLET=$(field "$(current vms/app)" anchor_wallet_key)
  # elasticsearch-setup holds all four ELK passwords: it is the reference.
  # Elasticsearch keeps the elastic password it first started with, so a
  # value already in Vault is kept.
  elk=$(current elasticsearch-setup/app)
  ELASTIC=$(field "$elk" elastic_password)
  KSYSTEM=$(field "$elk" kibana_system_password)
  LSWRITER=$(field "$elk" logstash_es_password)
  KADMIN=$(field "$elk" kibana_admin_password)
  [ -n "$ELASTIC" ] || ELASTIC=$(new_password)
  [ -n "$KSYSTEM" ] || KSYSTEM=$(new_password)
  [ -n "$LSWRITER" ] || LSWRITER=$(new_password)
  SUPERUSER=
  case $ROTATE in
    CORE_ACCESS_TOKEN_SECRET) ACCESS= ;;
    SMTP_PASSWORD)
      [ -n "$(env_value SMTP_USER)" ] || fail "SMTP_USER is empty in $ENV_FILE: Core sends without a password, there is none to rotate."
      SMTP= ;;
    JWT_SECRET) JWT= ;;
    KIBANA_ADMIN_PASSWORD) KADMIN= ;;
  esac
  if [ -z "$ACCESS" ]; then
    ACCESS=$(openssl rand -base64 32) || fail "OpenSSL could not generate random bytes."
  fi
  if [ -z "$JWT" ]; then
    JWT=$(openssl rand -hex 32) || fail "OpenSSL could not generate random bytes."
  fi
  ask_for=""
  [ -n "$WALLET" ] || ask_for="ANCHOR_WALLET_PRIVATE_KEY"
  # Core logs in to the SMTP server only with a user; Mailpit needs neither.
  [ -z "$(env_value SMTP_USER)" ] || [ -n "$SMTP" ] || ask_for="$ask_for SMTP_PASSWORD"
  # The Kibana login is the operator's own: typed once, never generated
  [ -n "$KADMIN" ] || ask_for="$ask_for KIBANA_ADMIN_PASSWORD"
  ask "$ask_for"
  mkdir -p "$KEYS_PROD_DIR"
  rm -f "$KEYS_PROD_DIR"/*.new
  KEY_USER=$(pair user "$KEY_USER")
  KEY_SERVICE=$(pair service "$KEY_SERVICE")
  KEY_ERASURE=$(pair erasure "$KEY_ERASURE")
  APP_SERVICES="core-backend core-frontend vms elasticsearch kibana logstash elasticsearch-setup"
fi
export ACCESS KEY_USER KEY_SERVICE KEY_ERASURE SMTP JWT SUPERUSER WALLET ELASTIC KSYSTEM LSWRITER KADMIN

# want_app <service>: the keys that service's agent renders from secret/<service>/app
want_app() {
  case $1 in
    # smtp_password is always there, empty without SMTP_USER: the agents
    # refuse a template key that is missing (error_on_missing_key), and Core
    # reads an empty SMTP_PASSWORD as unset
    core-backend) jq -cn '{access_token_secret: env.ACCESS, vms_user_key: env.KEY_USER,
        vms_service_key: env.KEY_SERVICE, vms_erasure_key: env.KEY_ERASURE, smtp_password: env.SMTP}' ;;
    core-frontend) jq -cn '{jwt_secret: env.JWT}' ;;
    core-seed-dev) jq -cn '{superuser_password: env.SUPERUSER}' ;;
    vms | anvil-deployer) jq -cn '{anchor_wallet_key: env.WALLET}' ;;
    elasticsearch) jq -cn '{elastic_password: env.ELASTIC}' ;;
    kibana) jq -cn '{kibana_system_password: env.KSYSTEM}' ;;
    logstash) jq -cn '{logstash_es_password: env.LSWRITER}' ;;
    elasticsearch-setup) jq -cn '{elastic_password: env.ELASTIC, kibana_system_password: env.KSYSTEM,
        logstash_es_password: env.LSWRITER, kibana_admin_password: env.KADMIN}' ;;
  esac
}

for service in $APP_SERVICES; do
  path="$service/app"
  CUR=$(current "$path")
  WANT=$(want_app "$service")
  export CUR WANT
  if jq -en '(env.CUR | fromjson) == (env.WANT | fromjson)' >/dev/null; then
    note "secret/$path is up to date"
  else
    changed=$(jq -rn '(env.CUR | fromjson) as $c | (env.WANT | fromjson) as $w
      | ($c + $w | keys[]) | select($c[.] != $w[.])')
    printf '%s' "$WANT" | vault kv put -mount=secret "$path" - >/dev/null \
      || fail "Could not write secret/$path."
    done_msg "wrote $(echo "$changed" | tr '\n' ' ')to secret/$path"
  fi
done
unset CUR WANT ACCESS KEY_USER KEY_SERVICE KEY_ERASURE SMTP JWT SUPERUSER WALLET ELASTIC KSYSTEM LSWRITER KADMIN

# The public halves, once Vault holds their private keys
if [ "$MODE" = prod ]; then
  for name in user service erasure; do
    pub="$KEYS_PROD_DIR/${name}_pub.pem"
    [ -e "$pub.new" ] || continue
    chmod 644 "$pub.new"
    mv "$pub.new" "$pub"
    done_msg "wrote $pub"
  done
fi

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
