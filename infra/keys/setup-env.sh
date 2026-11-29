#!/bin/sh
# The generated values of the env files, starting with the three development
# signing key pairs (user, service, erasure).
#
#   setup-env.sh init  create the pairs that do not exist yet, then write each
#                      private key, base64-encoded, into its line of the env file
#   setup-env.sh check verify everything, change nothing (run by `make dev`)
#   setup-env.sh prod-id
#                      prod only, with ENV_FILE=.env.prod (run by `make init-prod`):
#                      a random v4 UUID in SUPERUSER_BOOTSTRAP_ID when it is
#                      empty.
#   setup-env.sh prod-chain
#                      prod only, with ENV_FILE=.env.prod (run by `make
#                      check-chain-prod`): stops when one of the four chain
#                      settings is missing, blank or not a plain line. It
#                      does not change a file.
#   setup-env.sh prod-chain-env
#                      prod only, with ENV_FILE=.env.prod (run by `make
#                      check-chain-prod`): reads the render of
#                      infra/keys/chain-probe.yml on its standard input. It
#                      stops when Compose reads another value for a chain
#                      setting than the plain line holds. It needs jq.
# init also fills the dev superuser: a random v4 UUID in SUPERUSER_BOOTSTRAP_ID
# and a random password in DEV_SUPERUSER_PASSWORD, which the core-seed-dev
# service turns into an account; and the database passwords,
# VMS_DB_PASSWORD, VMS_APP_DB_PASSWORD, CORE_DB_PASSWORD and
# CORE_TEST_DB_PASSWORD, and the ELK passwords, ELASTIC_PASSWORD,
# KIBANA_SYSTEM_PASSWORD, LOGSTASH_ES_PASSWORD and KIBANA_ADMIN_PASSWORD,
# which infra/vault/operator.sh writes into the dev Vault. A value that is already set is never changed;
# a line that is missing is added, so an older env file only needs `make init`.
#
# A pair is either complete or absent. A half on its own, a pair whose halves
# do not match, or a key that is not P-256 stops with an error and changes
# nothing: it means something touched files nothing should touch, and creating
# a new key would hide that.
#
# KEYS_DIR (default infra/keys) and ENV_FILE (default .env.dev) can be set,
# for the tests.
set -eu

KEYS_DIR=${KEYS_DIR:-infra/keys}
ENV_FILE=${ENV_FILE:-.env.dev}
NAMES="user service erasure"
SUPERUSER_VARS="SUPERUSER_BOOTSTRAP_ID DEV_SUPERUSER_PASSWORD"
ELK_VARS="ELASTIC_PASSWORD KIBANA_SYSTEM_PASSWORD LOGSTASH_ES_PASSWORD KIBANA_ADMIN_PASSWORD"
GENERATED_VARS="$SUPERUSER_VARS VMS_DB_PASSWORD VMS_APP_DB_PASSWORD CORE_DB_PASSWORD CORE_TEST_DB_PASSWORD $ELK_VARS"
CHAIN_VARS="BLOCKCHAIN_RPC_URL BLOCKCHAIN_CHAIN_ID ANCHOR_CONTRACT_ADDRESS ANCHOR_WRITER_ADDRESS"

fail() { printf '\033[31m >> %s\033[0m\n' "$*" >&2; exit 1; }
done_msg() { printf '\033[32m >> %s\033[0m\n' "$*"; }
note() { printf '\033[34m >> %s\033[0m\n' "$*"; }

var_of() {
  case $1 in
    user) echo VMS_USER_PRIVATE_KEY_BASE64 ;;
    service) echo VMS_SERVICE_PRIVATE_KEY_BASE64 ;;
    erasure) echo VMS_ERASURE_PRIVATE_KEY_BASE64 ;;
  esac
}

# absent <name>: true when neither half exists
absent() {
  [ ! -e "$KEYS_DIR/$1_priv.pem" ] && [ ! -e "$KEYS_DIR/$1_pub.pem" ]
}

# verify_pair <name>: both halves exist, the private key is a valid P-256 key,
# and the public half is the one derived from it
verify_pair() {
  priv="$KEYS_DIR/$1_priv.pem"
  pub="$KEYS_DIR/$1_pub.pem"
  [ -s "$priv" ] || fail "$priv is missing or empty, but $pub exists. Something removed it: find out what first. To start this pair again, delete $pub and run 'make init'."
  [ -s "$pub" ] || fail "$pub is missing or empty, but $priv exists. Something removed it: find out what first. To start this pair again, delete $priv and run 'make init'."
  text=$(openssl ec -in "$priv" -noout -text 2>/dev/null) \
    || fail "$priv is not a valid EC private key."
  case $text in
    *"ASN1 OID: prime256v1"*) ;;
    *) fail "$priv is not a P-256 (prime256v1) key; the tokens are ES256." ;;
  esac
  derived=$(openssl ec -in "$priv" -pubout 2>/dev/null) \
    || fail "Could not derive the public key of $priv."
  stored=$(openssl ec -pubin -in "$pub" -pubout 2>/dev/null) \
    || fail "$pub is not a valid EC public key."
  if [ -z "$derived" ] || [ "$derived" != "$stored" ]; then
    fail "$pub does not belong to $priv. VMS would reject every token Core signs with it. Find out which half changed; nothing was modified."
  fi
}

# encoded <name>: the private key as one base64 line, never empty
encoded() {
  value=$(openssl base64 -A -in "$KEYS_DIR/$1_priv.pem") \
    || fail "Could not base64-encode $KEYS_DIR/$1_priv.pem."
  [ -n "$value" ] || fail "Base64 of $KEYS_DIR/$1_priv.pem came out empty."
  printf '%s' "$value"
}

# env_value <var>: the value of the first VAR= line of the env file
env_value() {
  grep "^$1=" "$ENV_FILE" | head -n 1 | cut -d= -f2-
}

# is_lower_uuid <value>: Core compares ids exactly, and the ids in tokens are
# lowercase
is_lower_uuid() {
  printf '%s\n' "$1" \
    | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
}

# check_id_line: the SUPERUSER_BOOTSTRAP_ID line is written plainly, once,
# and no shell variable of that name overrides it.
# Compose also accepts quotes, spaces, comments, `export` and CRLF, and uses
# the last of two lines; this script reads plain lines and the first one, so
# any other form would make the two read different ids.
check_id_line() {
  # Compose prefers a variable of the shell to the env file, even an empty one.
  [ -z "${SUPERUSER_BOOTSTRAP_ID+set}" ] \
    || fail "SUPERUSER_BOOTSTRAP_ID is set in this shell, and Compose would use it instead of $ENV_FILE. Run 'unset SUPERUSER_BOOTSTRAP_ID', then run this again."
  loose='^[[:space:]]*(export[[:space:]]+)?SUPERUSER_BOOTSTRAP_ID[[:space:]]*='
  rc=0
  count=$(grep -c -E "$loose" "$ENV_FILE") || rc=$?
  [ "$rc" -le 1 ] || fail "Could not read $ENV_FILE."
  [ "$count" -le 1 ] \
    || fail "SUPERUSER_BOOTSTRAP_ID appears $count times in $ENV_FILE, and Compose uses the last one. Keep one line."
  [ "$count" -eq 1 ] || return 0
  line=$(grep -E "$loose" "$ENV_FILE")
  case $line in
    SUPERUSER_BOOTSTRAP_ID=) return 0 ;;
    SUPERUSER_BOOTSTRAP_ID=*) ! is_lower_uuid "${line#SUPERUSER_BOOTSTRAP_ID=}" || return 0 ;;
  esac
  fail "SUPERUSER_BOOTSTRAP_ID in $ENV_FILE must be written as SUPERUSER_BOOTSTRAP_ID=<lowercase UUID>, alone on its line: no quotes, spaces, comment, 'export' or Windows line ending. Fix it by hand; empty it only if no superuser account was created with it yet."
}

# not_a_link: the env file is replaced in one step, which would turn a
# symbolic link into a plain file and leave its target unchanged
not_a_link() {
  [ ! -L "$ENV_FILE" ] \
    || fail "$ENV_FILE is a symbolic link; writing it would replace the link with a plain file. Put the file itself in its place, then run this again."
}

# new_uuid: a random v4 UUID, from openssl because uuidgen and
# /proc/sys/kernel/random/uuid are not on every machine
new_uuid() {
  hex=$(openssl rand -hex 16) || fail "OpenSSL could not generate random bytes."
  value=$(printf '%s\n' "$hex" | awk '
    length($0) == 32 && $0 !~ /[^0-9a-f]/ {
      digits = "0123456789abcdef"
      # version 4 in the 13th digit, variant 10xx in the 17th
      variant = substr(digits, (index(digits, substr($0, 17, 1)) - 1) % 4 + 9, 1)
      printf "%s-%s-4%s-%s%s-%s", substr($0, 1, 8), substr($0, 9, 4),
        substr($0, 14, 3), variant, substr($0, 18, 3), substr($0, 21, 12)
    }')
  [ -n "$value" ] || fail "Could not build a UUID from OpenSSL's output."
  printf '%s' "$value"
}

# new_password: 48 hex digits, so no character needs quoting in the env file,
# in Compose or in a shell
new_password() {
  value=$(openssl rand -hex 24) || fail "OpenSSL could not generate random bytes."
  [ ${#value} -eq 48 ] || fail "OpenSSL returned a password of the wrong length."
  printf '%s' "$value"
}

# set_var <file> <var> <value>: replaces the first VAR= line of the file, or
# adds one at the end, and checks it took effect
set_var() {
  next=$(mktemp "$ENV_FILE.XXXXXX") || fail "Could not create a temporary file next to $ENV_FILE."
  awk -v var="$2" -v value="$3" '
    !done && index($0, var "=") == 1 { print var "=" value; done = 1; next }
    { print }
    END { if (!done) print var "=" value }
  ' "$1" >"$next" || { rm -f "$next"; fail "Could not write $2."; }
  mv "$next" "$1"
  [ "$(grep "^$2=" "$1" | head -n 1 | cut -d= -f2-)" = "$3" ] \
    || fail "Writing $2 did not take effect; $ENV_FILE is unchanged."
}

generate() {
  priv="$KEYS_DIR/$1_priv.pem"
  pub="$KEYS_DIR/$1_pub.pem"
  tmp_priv="$priv.tmp.$$"
  tmp_pub="$pub.tmp.$$"
  # Write both halves under temporary names first: a failure leaves no half.
  if (umask 077 && openssl ecparam -name prime256v1 -genkey -noout -out "$tmp_priv") \
    && openssl ec -in "$tmp_priv" -pubout -out "$tmp_pub" 2>/dev/null \
    && [ -s "$tmp_priv" ] && [ -s "$tmp_pub" ]; then
    mv "$tmp_priv" "$priv"
    mv "$tmp_pub" "$pub"
    done_msg "generated $priv and $pub"
  else
    rm -f "$tmp_priv" "$tmp_pub"
    fail "OpenSSL could not generate the $1 key pair; nothing was written."
  fi
}

require_env_lines() {
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE does not exist. Copy it from .env.example first."
  for name in $NAMES; do
    var=$(var_of "$name")
    grep -q "^$var=" "$ENV_FILE" \
      || fail "$ENV_FILE has no $var= line. Add it from .env.example first."
  done
}

cmd_init() {
  command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required for the development keys."
  require_env_lines
  not_a_link
  check_id_line
  # Check every existing pair before creating anything.
  for name in $NAMES; do
    absent "$name" || verify_pair "$name"
  done
  for name in $NAMES; do
    if absent "$name"; then
      generate "$name"
    else
      note "$KEYS_DIR/${name}_priv.pem and ${name}_pub.pem exist and match, leaving them alone"
    fi
    verify_pair "$name"
  done
  # Write all three lines into a copy, then replace the env file in one step:
  # a failure on the way leaves it exactly as it was.
  tmp_env=$(mktemp "$ENV_FILE.XXXXXX") || fail "Could not create a temporary file next to $ENV_FILE."
  trap 'rm -f "$tmp_env"' EXIT
  cp "$ENV_FILE" "$tmp_env"
  for name in $NAMES; do
    var=$(var_of "$name")
    value=$(encoded "$name")
    next=$(mktemp "$ENV_FILE.XXXXXX") || fail "Could not create a temporary file next to $ENV_FILE."
    awk -v var="$var" -v value="$value" '
      !done && index($0, var "=") == 1 { print var "=" value; done = 1; next }
      { print }
    ' "$tmp_env" >"$next" || { rm -f "$next"; fail "Could not write $var."; }
    mv "$next" "$tmp_env"
    [ "$(grep "^$var=" "$tmp_env" | head -n 1 | cut -d= -f2-)" = "$value" ] \
      || fail "Writing $var did not take effect; $ENV_FILE is unchanged."
  done
  written=""
  for var in $GENERATED_VARS; do
    [ -z "$(grep "^$var=" "$tmp_env" | head -n 1 | cut -d= -f2-)" ] || continue
    case $var in
      SUPERUSER_BOOTSTRAP_ID) value=$(new_uuid) ;;
      *) value=$(new_password) ;;
    esac
    set_var "$tmp_env" "$var" "$value"
    written="$written $var"
  done
  mv "$tmp_env" "$ENV_FILE"
  trap - EXIT
  for name in $NAMES; do
    done_msg "$(var_of "$name") in $ENV_FILE matches $KEYS_DIR/${name}_priv.pem"
  done
  for var in $GENERATED_VARS; do
    case " $written " in
      *" $var "*) done_msg "generated $var in $ENV_FILE" ;;
      *) note "$var in $ENV_FILE is set, leaving it alone" ;;
    esac
  done
}

cmd_check() {
  command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to check the development keys."
  require_env_lines
  for name in $NAMES; do
    if absent "$name"; then
      fail "$KEYS_DIR/${name}_priv.pem and ${name}_pub.pem are missing. Run 'make init'."
    fi
    verify_pair "$name"
    var=$(var_of "$name")
    expected=$(encoded "$name")
    [ "$(env_value "$var")" = "$expected" ] \
      || fail "$var in $ENV_FILE does not match $KEYS_DIR/${name}_priv.pem. Run 'make init' to write it again."
  done
  # Checked here as well as by the seed: here it stops `make dev` before
  # anything is built, with this message as its last line.
  for var in $GENERATED_VARS; do
    [ -n "$(env_value "$var")" ] || fail "$var is empty or missing in $ENV_FILE. Run 'make init-keys'."
  done
  check_id_line
}

# Prod: Core lists the id from its first start, so `make superuser-create`
# can later create the account under it without a restart. No password is
# written: prod never stores one.
cmd_prod_id() {
  command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to generate the superuser id."
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE does not exist. Copy it from .env.example first."
  [ -r "$ENV_FILE" ] || fail "$ENV_FILE cannot be read."
  not_a_link
  check_id_line
  if [ -n "$(env_value SUPERUSER_BOOTSTRAP_ID)" ]; then
    note "SUPERUSER_BOOTSTRAP_ID in $ENV_FILE is set, leaving it alone"
    return
  fi
  value=$(new_uuid)
  tmp_env=$(mktemp "$ENV_FILE.XXXXXX") || fail "Could not create a temporary file next to $ENV_FILE."
  trap 'rm -f "$tmp_env"' EXIT
  cp "$ENV_FILE" "$tmp_env"
  set_var "$tmp_env" SUPERUSER_BOOTSTRAP_ID "$value"
  mv "$tmp_env" "$ENV_FILE"
  trap - EXIT
  done_msg "generated SUPERUSER_BOOTSTRAP_ID in $ENV_FILE"
}

# check_plain_line <name>: the line of a setting is written plainly, once,
# with a value, and no shell variable of that name overrides it. Compose
# reads the other forms too, and it gives some of them a blank value. A
# message never holds the line or its value.
check_plain_line() {
  name="$1"
  # Compose prefers a variable of the shell to the env file, even an empty one.
  eval "is_set=\${$name+set}"
  [ -z "$is_set" ] \
    || fail "$name is set in this shell, and Compose would use it instead of $ENV_FILE. Run 'unset $name', then run this again."
  loose="^[[:space:]]*(export[[:space:]]+)?${name}[[:space:]]*="
  rc=0
  count=$(grep -c -E "$loose" "$ENV_FILE") || rc=$?
  [ "$rc" -le 1 ] || fail "Could not read $ENV_FILE."
  [ "$count" -le 1 ] \
    || fail "$name appears $count times in $ENV_FILE, and Compose uses the last one. Keep one line. Step 2.2 of docs/RUNBOOK.md removes the chain lines of .env.example before it appends fuji-evaluation/prod.env."
  [ "$count" -ne 0 ] || fail "$name is missing in $ENV_FILE. fuji-evaluation/prod.env holds the chain lines of the evaluation (docs/RUNBOOK.md, step 2.2)."
  line=$(grep -E "$loose" "$ENV_FILE")
  case $line in
    "${name}"=) fail "$name is blank in $ENV_FILE. fuji-evaluation/prod.env holds the chain lines of the evaluation (docs/RUNBOOK.md, step 2.2)." ;;
    "${name}"=*) case ${line#"$name"=} in
        *[[:space:]\"\'#\$]*) ;;
        *) return 0 ;;
      esac ;;
  esac
  fail "$name in $ENV_FILE must be written as $name=<value>, alone on its line: no quotes, spaces, comment, '\$', 'export' or Windows line ending."
}

# Prod: Compose accepts a missing and a blank chain setting, and Core then
# stops at its start without the name of the setting.
cmd_prod_chain() {
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE does not exist. Copy it from .env.example first."
  [ -r "$ENV_FILE" ] || fail "$ENV_FILE cannot be read."
  for var in $CHAIN_VARS; do
    check_plain_line "$var"
  done
}

cmd_prod_chain_env() {
  if ! command -v jq >/dev/null 2>&1; then fail "jq is required to check the chain settings."; fi
  json=$(cat)
  for name in $CHAIN_VARS; do
    read_error="Could not read $name in the answer of Compose. infra/keys/chain-probe.yml must hold a label for it."
    got=$(printf '%s\n' "$json" | jq -r --arg name "$name" '.services.probe.labels[$name] | if . == null then error("missing") else . + "." end' 2>/dev/null) || fail "$read_error"
    [ -n "$got" ] || fail "$read_error"
    got=${got%.}
    want=$(env_value "$name")
    [ "$got" = "$want" ] || fail "Compose does not use the plain line of $name in $ENV_FILE. Another line sets $name again: Compose also reads the form '$name: value', and the last line decides. Keep only the plain line."
  done
}

case ${1:-} in
  init) cmd_init ;;
  check) cmd_check ;;
  prod-id) cmd_prod_id ;;
  prod-chain) cmd_prod_chain ;;
  prod-chain-env) cmd_prod_chain_env ;;
  *) fail "usage: $0 init|check|prod-id|prod-chain|prod-chain-env" ;;
esac
