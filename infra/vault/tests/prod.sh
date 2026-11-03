#!/bin/sh
# Tests of infra/vault/operator.sh in prod mode, each against a throwaway
# Vault (the repository's config.hcl, storage on tmpfs, set up by setup.sh),
# with its own env file, key folder and login folder: nothing of the dev or
# prod stack is touched.
#
#   A  no wallet key and no terminal: stops, names it, writes nothing
#   B  first run: token secrets generated, three key pairs made and their
#      public files match Vault, wallet key stored, no value printed
#   C  a second run changes nothing
#   D  a public file that does not match Vault stops it (control: a copy
#      without the comparison passes the same state)
#   E  a missing public file is written again from Vault
#   G  rotation replaces only the named value; the wallet key, a database
#      password and SMTP_PASSWORD without SMTP_USER are refused
#   H  an SMTP password with ' " $ and a space is stored exactly
#   I  a wallet key of the wrong shape is refused
#   F  a new Vault with public files left from an old one stops it, and its
#      advice, run as written, makes the next run pass
#   K  the ELK passwords: three generated, the Kibana one stored as given,
#      each service holds its own; a rerun keeps them; without the Kibana
#      one and no terminal it stops, naming it; a short one is refused;
#      ROTATE=KIBANA_ADMIN_PASSWORD replaces only it, ROTATE=ELASTIC_PASSWORD
#      is refused; one with a tab is refused and nothing is written
#   T  on a terminal: a pasted NAME=value block is stored and not shown
#      (control: with echo left on the transcript shows it); a misspelled
#      name is refused and nothing is stored
#
# Needs Docker, expect, jq and openssl. Run with `make test-vault`.
# shellcheck disable=SC2015 # pass and bad return 0: `A && pass || bad` is an if-else
set -eu

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$ROOT"
for tool in docker expect jq openssl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is not installed" >&2; exit 1; }
done
W=$(mktemp -d "${TMPDIR:-/tmp}/agora-vault-prod.XXXXXX")
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
V=""
newvault() {
  [ -z "$V" ] || docker rm -f "$V" >/dev/null
  V=vtest-pm-$$-$1
  docker run -d --name "$V" -e VAULT_ADDR=http://127.0.0.1:8200 --tmpfs /vault/file:uid=100,gid=1000 \
    -v "$ROOT/infra/vault/config.hcl:/vault/config/config.hcl:ro" \
    -v "$ROOT/infra/vault/policies:/vault/policies:ro" hashicorp/vault:2.1.1 vault server -config=/vault/config/config.hcl >/dev/null
  i=0; until docker exec "$V" vault status >/dev/null 2>&1; [ $? -ne 1 ]; do i=$((i+1)); [ $i -lt 30 ] || { echo "vault did not start" >&2; exit 1; }; sleep 1; done
  init=$(docker exec "$V" vault operator init -key-shares=1 -key-threshold=1 -format=json)
  docker exec "$V" vault operator unseal "$(echo "$init" | jq -er '.unseal_keys_b64[0]')" >/dev/null
  ROOTTOK=$(echo "$init" | jq -er .root_token)
  i=0; until docker exec "$V" vault status >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 30 ] || { echo "vault did not unseal" >&2; exit 1; }; sleep 1; done
  docker exec -i -e VAULT_TOKEN="$ROOTTOK" -e OPERATOR_PASSWORD=pw "$V" sh < infra/vault/setup.sh >"$W/setup.out" 2>&1 || { echo "setup failed: $(cat "$W/setup.out")" >&2; exit 1; }
}
trap '[ -z "$V" ] || docker rm -f "$V" >/dev/null; rm -rf "$W"' EXIT
cp .env.example "$W/env.prod"
# The Kibana login is typed by the operator; the cases below give it as the
# variable, except K, which checks what happens without it
KADMIN="kibana-admin-$(openssl rand -hex 8)"
export ENV_FILE="$W/env.prod" KEYS_PROD_DIR="$W/keys" RUN_DIR="$W/run" OPERATOR_PASSWORD=pw KIBANA_ADMIN_PASSWORD="$KADMIN"
op() { VAULT_CONTAINER=$V sh "${OP:-infra/vault/operator.sh}" prod </dev/null >"$W/out" 2>&1; }
get() {
  t=$(printf pw | docker exec -i "$V" vault write -field=token auth/userpass/login/operator password=-)
  docker exec -e VAULT_TOKEN="$t" "$V" vault kv get -mount=secret -field="$2" "$1" 2>/dev/null || true
}
derive() { printf '%s' "$1" | openssl base64 -d -A | openssl ec -pubout 2>/dev/null; }
norm() { openssl ec -pubin -in "$1" -pubout 2>/dev/null; }
WALLET=$(openssl rand -hex 32)

newvault 1
# A: no wallet key, no terminal
if op; then bad "A: ran without a wallet key"; else
  grep -q 'Vault has no value yet for: ANCHOR_WALLET_PRIVATE_KEY' "$W/out" && pass "A: stops, naming the missing wallet key" || bad "A: wrong message: $(cat "$W/out")"
  [ -z "$(get core-backend/app access_token_secret)" ] && pass "A: nothing written to core-backend/app" || bad "A: core-backend/app was written"
fi
# B: first run
if (ANCHOR_WALLET_PRIVATE_KEY=$WALLET op); then pass "B: first run passes"; else bad "B: first run failed: $(cat "$W/out")"; fi
ok=1; for k in user service erasure; do
  [ -s "$W/keys/${k}_pub.pem" ] || ok=0
  [ "$(derive "$(get core-backend/app vms_${k}_key)")" = "$(norm "$W/keys/${k}_pub.pem")" ] || ok=0
done
[ $ok = 1 ] && pass "B: three public files written, each matching Vault's private key" || bad "B: key files missing or not matching"
[ "$(get vms/app anchor_wallet_key)" = "$WALLET" ] && pass "B: wallet key stored as given" || bad "B: wallet key not stored"
[ "$(get core-frontend/app jwt_secret | wc -c)" -eq 64 ] && pass "B: JWT_SECRET generated (64 hex)" || bad "B: JWT_SECRET missing"
[ "$(get core-backend/app access_token_secret | openssl base64 -d -A | wc -c)" -eq 32 ] && pass "B: access token secret = 32 random bytes" || bad "B: access token secret wrong"
[ -z "$(get core-backend/app smtp_password)" ] && pass "B: no SMTP password while SMTP_USER is empty" || bad "B: SMTP password stored"
grep -q 'JWT_SECRET in .*is not used' "$W/out" && pass "B: notes the unused JWT_SECRET line of .env.prod" || bad "B: no note on .env.prod's JWT_SECRET"
grep -q "$WALLET" "$W/out" && bad "B: wallet key printed" || pass "B: no value printed"
# C: rerun keeps everything
sum1=$(cat "$W"/keys/*.pem | openssl dgst -sha256); jwt1=$(get core-frontend/app jwt_secret)
if op; then
  sum2=$(cat "$W"/keys/*.pem | openssl dgst -sha256)
  [ "$sum1" = "$sum2" ] && [ "$jwt1" = "$(get core-frontend/app jwt_secret)" ] && grep -q 'secret/core-backend/app is up to date' "$W/out" \
    && pass "C: rerun changes nothing (no wallet key needed)" || bad "C: rerun changed something"
else bad "C: rerun failed: $(cat "$W/out")"; fi
# K: the ELK passwords
el=$(get elasticsearch-setup/app elastic_password); ks=$(get elasticsearch-setup/app kibana_system_password)
lw=$(get elasticsearch-setup/app logstash_es_password)
hex=1; for v in "$el" "$ks" "$lw"; do printf '%s' "$v" | grep -Eq '^[0-9a-f]{48}$' || hex=0; done
[ $hex = 1 ] && [ "$el" != "$ks" ] && [ "$ks" != "$lw" ] && [ "$el" != "$lw" ] \
  && pass "K1: three different ELK passwords generated (48 hex)" || bad "K1: ELK passwords not generated"
[ "$(get elasticsearch-setup/app kibana_admin_password)" = "$KADMIN" ] && pass "K1: Kibana password stored as given" || bad "K1: Kibana password not stored"
[ "$(get elasticsearch/app elastic_password)" = "$el" ] && [ "$(get kibana/app kibana_system_password)" = "$ks" ] \
  && [ "$(get logstash/app logstash_es_password)" = "$lw" ] && [ -z "$(get kibana/app kibana_admin_password)" ] \
  && pass "K1: Elasticsearch, Kibana and Logstash each hold only their own password" || bad "K1: the services' ELK secrets are wrong"
grep -q "$KADMIN" "$W/out" && bad "K1: Kibana password printed" || pass "K1: Kibana password not printed"
if (unset KIBANA_ADMIN_PASSWORD; op) && [ "$(get elasticsearch-setup/app elastic_password)" = "$el" ] \
  && [ "$(get elasticsearch-setup/app kibana_admin_password)" = "$KADMIN" ]; then
  pass "K2: a rerun keeps the ELK passwords and needs no Kibana password"
else bad "K2: rerun changed the ELK passwords: $(cat "$W/out")"; fi
if (ROTATE=KIBANA_ADMIN_PASSWORD KIBANA_ADMIN_PASSWORD=new-kibana-password op) \
  && [ "$(get elasticsearch-setup/app kibana_admin_password)" = new-kibana-password ] \
  && [ "$(get elasticsearch-setup/app elastic_password)" = "$el" ]; then
  pass "K5: ROTATE=KIBANA_ADMIN_PASSWORD replaces only it"
else bad "K5: Kibana rotation: $(cat "$W/out")"; fi
if (ROTATE=ELASTIC_PASSWORD op); then bad "K5: ROTATE=ELASTIC_PASSWORD accepted"; else
  grep -q 'ELASTIC_PASSWORD is not rotated' "$W/out" && pass "K5: ROTATE=ELASTIC_PASSWORD refused" || bad "K5: wrong message: $(cat "$W/out")"; fi
# D: a public file that does not match
cp "$W/keys/user_pub.pem" "$W/user.keep"; cp "$W/keys/service_pub.pem" "$W/keys/user_pub.pem"
if op; then bad "D: ran with a mismatched user_pub.pem"; else
  grep -q 'user_pub.pem does not belong to the user private key' "$W/out" && pass "D: mismatch stops with its message" || bad "D: wrong message: $(cat "$W/out")"; fi
# shellcheck disable=SC2016 # the pattern is the script's own text
sed 's/|| fail "$pub does not belong/|| : "$pub does not belong/' infra/vault/operator.sh >"$W/ctl-d.sh"
cmp -s infra/vault/operator.sh "$W/ctl-d.sh" && bad "D control: sed did not match"
if (OP="$W/ctl-d.sh" op); then pass "D control: without the comparison the same state passes (the test reaches it)"; else bad "D control: still fails: $(cat "$W/out")"; fi
cp "$W/user.keep" "$W/keys/user_pub.pem"
# E: a missing public file is written back from Vault
rm "$W/keys/erasure_pub.pem"
if op && [ "$(derive "$(get core-backend/app vms_erasure_key)")" = "$(norm "$W/keys/erasure_pub.pem")" ]; then pass "E: missing erasure_pub.pem rebuilt from Vault"; else bad "E: not rebuilt: $(cat "$W/out")"; fi
# G: rotation
old_user=$(get core-backend/app vms_user_key); old_service=$(get core-backend/app vms_service_key); jwt1=$(get core-frontend/app jwt_secret)
if (ROTATE=JWT_SECRET op) && [ "$(get core-frontend/app jwt_secret)" != "$jwt1" ] && [ "$(get core-backend/app vms_user_key)" = "$old_user" ]; then pass "G: ROTATE=JWT_SECRET replaces only it"; else bad "G: JWT rotation: $(cat "$W/out")"; fi
if (ROTATE=VMS_USER_PRIVATE_KEY_BASE64 op); then
  nu=$(get core-backend/app vms_user_key)
  [ "$nu" != "$old_user" ] && [ "$(derive "$nu")" = "$(norm "$W/keys/user_pub.pem")" ] && [ "$(get core-backend/app vms_service_key)" = "$old_service" ] \
    && pass "G: user pair rotated, file matches, service key kept" || bad "G: user rotation wrong"
else bad "G: user rotation failed: $(cat "$W/out")"; fi
for n in ANCHOR_WALLET_PRIVATE_KEY CORE_DB_PASSWORD SMTP_PASSWORD; do
  if (ROTATE=$n op); then bad "G: ROTATE=$n accepted"; else pass "G: ROTATE=$n refused: $(tail -1 "$W/out" | cut -c1-90)"; fi
done
# H: SMTP password with awkward characters, from the variable
printf 'SMTP_USER=mailer\n' >>"$W/env.prod"
PW="pa'ss word\$x\"y"
if (SMTP_PASSWORD=$PW op) && [ "$(get core-backend/app smtp_password)" = "$PW" ]; then pass "H: SMTP password with ' \" \$ and a space stored exactly"; else bad "H: SMTP: $(cat "$W/out")"; fi
# K3, K4: a new Vault without the Kibana password, then with a short one
newvault 2; rm -f "$W"/keys/*.pem
if (unset KIBANA_ADMIN_PASSWORD; ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op); then bad "K3: ran without a Kibana password"; else
  grep -q 'Vault has no value yet for: KIBANA_ADMIN_PASSWORD' "$W/out" && [ -z "$(get elasticsearch-setup/app elastic_password)" ] \
    && pass "K3: stops, naming KIBANA_ADMIN_PASSWORD, nothing written" || bad "K3: $(cat "$W/out")"; fi
if (KIBANA_ADMIN_PASSWORD=short ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op); then bad "K4: short Kibana password accepted"; else
  grep -q 'KIBANA_ADMIN_PASSWORD must have at least 12 characters' "$W/out" && pass "K4: short Kibana password refused" || bad "K4: $(cat "$W/out")"; fi
# K6: a tab would reach setup.sh raw and fail every start (review of #306)
TAB=$(printf '\t')
if (KIBANA_ADMIN_PASSWORD="long-enough${TAB}password" ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op); then bad "K6: Kibana password with a tab accepted"; else
  grep -q 'KIBANA_ADMIN_PASSWORD holds a tab or another control character' "$W/out" && [ -z "$(get elasticsearch-setup/app kibana_admin_password)" ] \
    && pass "K6: Kibana password with a tab refused, nothing written" || bad "K6: $(cat "$W/out")"; fi
# I: wallet key of the wrong shape
rm -f "$W"/keys/*.pem
if (ANCHOR_WALLET_PRIVATE_KEY=0x1234 SMTP_PASSWORD=x op); then bad "I: short wallet key accepted"; else grep -q 'must be 64 hex digits' "$W/out" && pass "I: short wallet key refused" || bad "I: wrong message: $(cat "$W/out")"; fi
# F: Vault lost, public files kept
newvault 3; rm -f "$W"/keys/*.pem
(ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op) || { bad "F setup: $(cat "$W/out")"; }
newvault 4
if (ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op); then bad "F: new Vault accepted the old public files"; else
  grep -q 'exists, but Vault holds no user private key' "$W/out" && pass "F: new Vault + old public files stops with the move-aside advice" || bad "F: wrong message: $(cat "$W/out")"; fi
# F2: the advice, followed as written, makes the next run pass
advice=$(sed -n "s/.*Move the folder aside ('\([^']*\)').*/\1/p" "$W/out")
if [ -n "$advice" ] && sh -c "$advice" && (ANCHOR_WALLET_PRIVATE_KEY=$WALLET SMTP_PASSWORD=x op) \
  && [ "$(derive "$(get core-backend/app vms_user_key)")" = "$(norm "$W/keys/user_pub.pem")" ]; then
  pass "F2: '$advice', then one rerun, makes three new pairs that match Vault"
else bad "F2: following the advice did not work: $(tail -2 "$W/out")"; fi

# T: the pasted block on a terminal
cp .env.example "$W/env.prod"; printf 'SMTP_USER=mailer\n' >>"$W/env.prod"
rm -rf "$W/keys"
# paste <script> <lines...>: runs the script on a pty, sends the lines when asked
paste() {
  script=$1; shift
  # shellcheck disable=SC2016 # expect's variables
  LINES_TO_SEND=$(printf '%s\r' "$@") VAULT_CONTAINER=$V SCRIPT=$script expect -c '
    log_user 1
    set timeout 60
    spawn sh $env(SCRIPT) prod
    expect "then an empty line:"
    send -- "$env(LINES_TO_SEND)\r"
    expect eof
    catch wait r
    exit [lindex $r 3]
  ' >"$W/tty.out" 2>&1
}
newvault 1
if paste infra/vault/operator.sh "ANCHOR_WALLET_PRIVATE_KEY=$WALLET" "SMTP_PASSWORD=s3cret   "; then
  [ "$(get vms/app anchor_wallet_key)" = "$WALLET" ] && [ "$(get core-backend/app smtp_password)" = s3cret ] \
    && pass "T1: pasted block stored both values, trailing spaces and CR stripped" || bad "T1: values not stored as pasted"
else bad "T1: failed: $(tail -3 "$W/tty.out")"; fi
grep -q "$WALLET" "$W/tty.out" && bad "T1: the wallet key shows in the transcript" || pass "T1: the pasted wallet key is not shown"
# control: a copy that never turns echo off shows it, so the transcript records echo
sed 's/  stty -echo || fail "Could not turn the terminal echo off; nothing is asked."/  : || fail/' infra/vault/operator.sh >"$W/echo.sh"
cmp -s infra/vault/operator.sh "$W/echo.sh" && bad "control sed did not match"
newvault 2
paste "$W/echo.sh" "ANCHOR_WALLET_PRIVATE_KEY=$WALLET" "SMTP_PASSWORD=s3cret" || :
grep -q "$WALLET" "$W/tty.out" && pass "T1 control: with echo on, the transcript shows the key" || bad "T1 control: transcript never shows the key; T1 proves nothing"
newvault 3
if paste infra/vault/operator.sh "ANCHOR_WALLET_PRIVATE_KEY=$WALLET" "SMPT_PASSWORD=typo"; then bad "T2: unknown name accepted"; else
  grep -q "'SMPT_PASSWORD' is not asked here" "$W/tty.out" && [ -z "$(get vms/app anchor_wallet_key)" ] \
    && pass "T2: misspelled name refused, nothing stored" || bad "T2: $(tail -3 "$W/tty.out")"; fi
[ "$fails" -eq 0 ] && echo "RESULT: all passed" || { echo "RESULT: $fails failed" >&2; exit 1; }
