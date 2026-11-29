#!/bin/sh
# Tests for the first-time setup and the checks run before every start:
# infra/keys/setup-env.sh (init, check, prod-id, prod-chain, prod-chain-env),
# infra/certs/check-certs.sh and the `make init-certs`, `make init-prod`
# and `make evaluate` steps, and the certificate stop of `make prod`.
# Each case runs in its own temporary folder; nothing of the working
# copy is read or changed except the scripts under test.
# Needs openssl, make, awk, jq and the Docker CLI with Compose. The cases
# of `make evaluate` run `docker compose config`, which does not need a
# daemon. Run with `make test-init`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
keys_script="$root/infra/keys/setup-env.sh"
certs_script="$root/infra/certs/check-certs.sh"
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-init-tests.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0
n=0
CHAIN_VARS="BLOCKCHAIN_RPC_URL BLOCKCHAIN_CHAIN_ID ANCHOR_CONTRACT_ADDRESS ANCHOR_WRITER_ADDRESS"
unset $CHAIN_VARS

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

real_docker=$(command -v docker || true)
"$real_docker" compose version >/dev/null 2>&1 || bad "the Docker CLI with Compose is missing: the cases of make evaluate run 'docker compose config'"

# new_case: a fresh folder with a copy of .env.example as .env.dev
new_case() {
  n=$((n + 1))
  sb="$work/$n"
  mkdir -p "$sb/keys" "$sb/infra/certs"
  cp "$root/.env.example" "$sb/.env.dev"
  export KEYS_DIR="$sb/keys" ENV_FILE="$sb/.env.dev" CERTS_DIR="$sb/infra/certs"
}

# prod_case: a fresh folder with the Makefile, .env.prod, the probe file,
# the two scripts that `make evaluate` and `make prod` call, and a stand-in
# docker. The stand-in writes each call to docker.log and answers as a Vault
# that is not initialized. It gives the probe call of check-chain-prod to
# the real docker. It reports the volume t_core only when has-volume exists.
prod_case() {
  new_case
  mkdir -p "$sb/infra/keys" "$sb/shim"
  cp "$keys_script" "$sb/infra/keys/setup-env.sh"
  cp "$certs_script" "$sb/infra/certs/check-certs.sh"
  cp "$root/Makefile" "$sb/Makefile"
  cp "$root/.env.example" "$sb/.env.prod"
  cp "$root/infra/keys/chain-probe.yml" "$sb/infra/keys"
  cat > "$sb/shim/docker" <<'EOF'
#!/bin/sh
echo "$@" >> "$SB/docker.log"
case " $* " in
  *" infra/keys/chain-probe.yml"*) exec "$REAL_DOCKER" "$@" ;;
  *" config --format json "*) echo '{"volumes":{"core-db-prod-data":{"name":"t_core"},"vms-db-prod-data":{"name":"t_vms"}}}' ;;
  *" volume ls "*t_core*) if [ -f "$SB/has-volume" ]; then echo 't_core'; fi ;;
  *" volume ls "*t_vms*) ;;
  *" vault status -format=json "*) if [ -f "$SB/initialized" ]; then echo '{"initialized": true}'; else echo '{"initialized": false}'; fi ;;
  *" timeout 30 "*) ;;
  *" up -d vault "*) ;;
  *) echo "stand-in docker: unexpected call: $*" >&2; exit 1 ;;
esac
EOF
  chmod +x "$sb/shim/docker"
}

# run_make <target>: runs the target in the case folder without a terminal,
# with the stand-in first on the PATH. The exit code is in rc.
run_make() {
  rc=0
  SB="$sb" REAL_DOCKER="$real_docker" PATH="$sb/shim:$PATH" make -s -C "$sb" "$1" </dev/null >"$sb/out" 2>&1 || rc=$?
}

# new_pair: a valid certificate and key, made without make
new_pair() {
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$CERTS_DIR/key.pem" -out "$CERTS_DIR/cert.pem" -days 1 -subj /CN=localhost 2>/dev/null
}

# pair_sum: the checksums of the pair, to compare before and after
pair_sum() {
  cksum "$CERTS_DIR/cert.pem" "$CERTS_DIR/key.pem"
}

keys() { sh "$keys_script" "$@" >"$sb/out" 2>&1; }
# sums: one checksum line per file of the case, to compare before and after
sums() { (cd "$sb" && find . -type f ! -name out ! -name 'shim*' | sort | xargs cksum); }
# expect_fail <name> <text in the message> <command...>: non-zero exit, the
# message, and no file of the case changed
expect_fail() {
  name=$1 text=$2
  shift 2
  before=$(sums)
  if "$@" >"$sb/out" 2>&1; then bad "$name: exited 0"; return; fi
  if ! grep -q -- "$text" "$sb/out"; then bad "$name: message lacks '$text': $(cat "$sb/out")"; return; fi
  if [ "$(sums)" != "$before" ]; then bad "$name: files changed"; return; fi
  pass "$name"
}
value_of() { grep "^$1=" "$ENV_FILE" | head -n 1 | cut -d= -f2-; }

# 1. fresh: three pairs, three lines filled, and the check passes
new_case
if keys init && keys check; then
  ok=1
  for k in user service erasure; do
    if [ ! -s "$KEYS_DIR/${k}_priv.pem" ] || [ ! -s "$KEYS_DIR/${k}_pub.pem" ]; then ok=0; fi
  done
  for v in VMS_USER_PRIVATE_KEY_BASE64 VMS_SERVICE_PRIVATE_KEY_BASE64 VMS_ERASURE_PRIVATE_KEY_BASE64; do
    if [ -z "$(value_of "$v")" ]; then ok=0; fi
  done
  # the value decodes back to the key file
  decoded=$(value_of VMS_SERVICE_PRIVATE_KEY_BASE64 | openssl base64 -d -A)
  if [ "$decoded" != "$(cat "$KEYS_DIR/service_priv.pem")" ]; then ok=0; fi
  if [ "$ok" = 1 ]; then pass "fresh init creates three pairs and fills .env.dev"; else bad "fresh init: missing file or value"; fi
else
  bad "fresh init or check failed: $(cat "$sb/out")"
fi
fresh="$sb"

# 2. a second init changes nothing
before=$(sums)
if keys init && [ "$(sums)" = "$before" ]; then pass "second init changes no file"; else bad "second init changed files or failed"; fi

# 3. the check alone, on a copy of .env.example: values empty
new_case
mkdir -p "$KEYS_DIR"
cp "$fresh"/keys/*.pem "$KEYS_DIR/"
expect_fail "check with empty .env.dev values" "Run 'make init'" keys check

# 4. a missing public half: init and check fail, nothing created
new_case
keys init
rm "$KEYS_DIR/erasure_pub.pem"
expect_fail "init with a missing public key" "erasure_pub.pem is missing" keys init
expect_fail "check with a missing public key" "erasure_pub.pem is missing" keys check

# 5. a missing private half
new_case
keys init
rm "$KEYS_DIR/user_priv.pem"
expect_fail "init with a missing private key" "user_priv.pem is missing" keys init

# 6. halves of two different pairs
new_case
keys init
cp "$KEYS_DIR/user_pub.pem" "$KEYS_DIR/service_pub.pem"
expect_fail "init with a mismatched pair" "does not belong to" keys init
expect_fail "check with a mismatched pair" "does not belong to" keys check

# 7. a private key that is not a key
new_case
keys init
printf 'not a key\n' >"$KEYS_DIR/user_priv.pem"
expect_fail "init with a corrupt private key" "not a valid EC private key" keys init

# 8. a key on another curve (the tokens are ES256)
new_case
openssl ecparam -name secp384r1 -genkey -noout -out "$KEYS_DIR/user_priv.pem" 2>/dev/null
openssl ec -in "$KEYS_DIR/user_priv.pem" -pubout -out "$KEYS_DIR/user_pub.pem" 2>/dev/null
expect_fail "init with a P-384 key" "not a P-256" keys init

# 9. .env.dev changed by hand: check fails, init writes it again
new_case
keys init
awk '/^VMS_USER_PRIVATE_KEY_BASE64=/ { print "VMS_USER_PRIVATE_KEY_BASE64=edited"; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "check with an edited .env.dev value" "does not match" keys check
if keys init && keys check; then pass "init writes the edited value again"; else bad "init after edit: $(cat "$sb/out")"; fi

# 10. a .env.dev without one of the lines: init fails, nothing created
new_case
grep -v '^VMS_ERASURE_PRIVATE_KEY_BASE64=' "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "init with a .env.dev line missing" "has no VMS_ERASURE_PRIVATE_KEY_BASE64= line" keys init

# 11. openssl fails while encoding: init fails and .env.dev stays as it was
new_case
keys init
real=$(command -v openssl)
mkdir -p "$sb/shim"
printf '#!/bin/sh\ncase " $* " in *" base64 "*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real" >"$sb/shim/openssl"
chmod +x "$sb/shim/openssl"
awk '/^VMS_USER_PRIVATE_KEY_BASE64=/ { print "VMS_USER_PRIVATE_KEY_BASE64=old"; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "init when openssl base64 fails" "Could not base64-encode" env PATH="$sb/shim:$PATH" sh "$keys_script" init

# 12. openssl fails while generating: no half-written pair is left
new_case
mkdir -p "$sb/shim"
printf '#!/bin/sh\ncase " $* " in *" ecparam "*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real" >"$sb/shim/openssl"
chmod +x "$sb/shim/openssl"
expect_fail "init when openssl cannot generate" "could not generate" env PATH="$sb/shim:$PATH" sh "$keys_script" init

# 13. certificate: matching pair passes, a foreign key or a missing half fails
new_case
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout "$CERTS_DIR/key.pem" -out "$CERTS_DIR/cert.pem" -days 1 -subj /CN=localhost 2>/dev/null
if sh "$certs_script" >"$sb/out" 2>&1; then pass "certificate check accepts a matching pair"; else bad "certificate check: $(cat "$sb/out")"; fi
openssl ecparam -name prime256v1 -genkey -noout -out "$CERTS_DIR/key.pem" 2>/dev/null
expect_fail "certificate check with a foreign key" "was not made for" sh "$certs_script"
rm "$CERTS_DIR/key.pem"
expect_fail "certificate check with the key missing" "Missing private key" sh "$certs_script"

# 14. make init-certs: creates a missing pair, then leaves it alone
new_case
mkdir -p "$sb/infra/certs"
cp "$certs_script" "$sb/infra/certs/check-certs.sh"
# A copy, since init-certs calls make again for the certs step.
cp "$root/Makefile" "$sb/Makefile"
CERTS_DIR="$sb/infra/certs"
if make -s -C "$sb" init-certs >"$sb/out" 2>&1 \
  && [ -s "$sb/infra/certs/cert.pem" ] && [ -s "$sb/infra/certs/key.pem" ]; then
  before=$(sums)
  if make -s -C "$sb" init-certs >"$sb/out" 2>&1 && [ "$(sums)" = "$before" ]; then
    pass "make init-certs creates a missing certificate and leaves it alone on a second run"
  else
    bad "second make init-certs changed the certificate or failed: $(cat "$sb/out")"
  fi
else
  bad "make init-certs did not create the certificate: $(cat "$sb/out")"
fi
rm "$sb/infra/certs/key.pem"
expect_fail "make init-certs with the key missing" "Missing private key" make -s -C "$sb" init-certs

# 15. the dev superuser: fresh init writes a v4 UUID and a 48-digit hex
# password (case 2 shows a second init keeps them), and two setups differ
id=$(ENV_FILE="$fresh/.env.dev" value_of SUPERUSER_BOOTSTRAP_ID)
password=$(ENV_FILE="$fresh/.env.dev" value_of DEV_SUPERUSER_PASSWORD)
if printf '%s\n' "$id" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' \
  && printf '%s\n' "$password" | grep -Eq '^[0-9a-f]{48}$'; then
  pass "fresh init writes a v4 superuser id and a hex password"
else
  bad "fresh init superuser values: id '$id', password '$password'"
fi
new_case
keys init
if [ "$(value_of SUPERUSER_BOOTSTRAP_ID)" != "$id" ] && [ "$(value_of DEV_SUPERUSER_PASSWORD)" != "$password" ]; then
  pass "two setups get different superuser values"
else
  bad "two setups got the same superuser id or password"
fi

# 16. values set by hand are never changed
new_case
awk '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-111111111111"; next }
  /^DEV_SUPERUSER_PASSWORD=/ { print "DEV_SUPERUSER_PASSWORD=chosen-by-hand"; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
if keys init && [ "$(value_of SUPERUSER_BOOTSTRAP_ID)" = 11111111-1111-4111-8111-111111111111 ] \
  && [ "$(value_of DEV_SUPERUSER_PASSWORD)" = chosen-by-hand ]; then
  pass "init keeps superuser values that are set"
else
  bad "init changed a set superuser value: $(cat "$sb/out")"
fi

# 17. an older .env.dev without the two lines, and without a final newline:
# init adds them, each once, and the last line stays whole
new_case
grep -v -e '^SUPERUSER_BOOTSTRAP_ID=' -e '^DEV_SUPERUSER_PASSWORD=' "$ENV_FILE" >"$sb/env"
printf 'LAST_LINE=kept' >>"$sb/env"
mv "$sb/env" "$ENV_FILE"
if keys init && [ "$(grep -c '^SUPERUSER_BOOTSTRAP_ID=.' "$ENV_FILE")" = 1 ] \
  && [ "$(grep -c '^DEV_SUPERUSER_PASSWORD=.' "$ENV_FILE")" = 1 ] \
  && [ "$(value_of LAST_LINE)" = kept ]; then
  pass "init adds missing superuser lines to an older .env.dev"
else
  bad "init on an older .env.dev: $(cat "$sb/out")"
fi

# 18. openssl rand fails: init fails and .env.dev stays as it was
new_case
keys init
awk '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID="; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
mkdir -p "$sb/shim"
printf '#!/bin/sh\ncase " $* " in *" rand "*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real" >"$sb/shim/openssl"
chmod +x "$sb/shim/openssl"
expect_fail "init when openssl rand fails" "could not generate random bytes" env PATH="$sb/shim:$PATH" sh "$keys_script" init

# 19. check stops `make dev` before anything starts when a superuser value is
# empty or the id is not a lowercase UUID, and accepts what init wrote
new_case
keys init
if keys check; then pass "check accepts the superuser values init wrote"; else bad "check after init: $(cat "$sb/out")"; fi
awk '/^DEV_SUPERUSER_PASSWORD=/ { print "DEV_SUPERUSER_PASSWORD="; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "check with an empty superuser password" "DEV_SUPERUSER_PASSWORD is empty or missing" keys check
new_case
keys init
upper=$(value_of SUPERUSER_BOOTSTRAP_ID | tr a-f A-F)
awk -v id="$upper" '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID=" id; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "check with a superuser id in capitals" "<lowercase UUID>, alone on its line" keys check

# 20. prod-id on a fresh .env.prod: a v4 UUID in SUPERUSER_BOOTSTRAP_ID, no
# other line changed (no password: prod never stores one), and a second run
# changes nothing
new_case
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
if keys prod-id; then
  id=$(value_of SUPERUSER_BOOTSTRAP_ID)
  if printf '%s\n' "$id" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' \
    && [ "$(grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$ENV_FILE")" = "$(grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$root/.env.example")" ]; then
    pass "prod-id writes a v4 id and changes no other line"
  else
    bad "prod-id on a fresh .env.prod: id '$id', or another line changed"
  fi
else
  bad "prod-id on a fresh .env.prod failed: $(cat "$sb/out")"
fi
before=$(sums)
if keys prod-id && [ "$(sums)" = "$before" ] && grep -q 'leaving it alone' "$sb/out"; then
  pass "second prod-id changes nothing"
else
  bad "second prod-id changed files or failed: $(cat "$sb/out")"
fi

# 21. prod-id keeps an id set by hand
awk '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-111111111111"; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
if keys prod-id && [ "$(value_of SUPERUSER_BOOTSTRAP_ID)" = 11111111-1111-4111-8111-111111111111 ]; then
  pass "prod-id keeps an id that is set"
else
  bad "prod-id changed a set id: $(cat "$sb/out")"
fi

# 22. an older .env.prod without the line, and without a final newline
new_case
ENV_FILE="$sb/.env.prod"
grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$root/.env.example" >"$ENV_FILE"
printf 'LAST_LINE=kept' >>"$ENV_FILE"
if keys prod-id && [ "$(grep -c '^SUPERUSER_BOOTSTRAP_ID=.' "$ENV_FILE")" = 1 ] \
  && [ "$(value_of LAST_LINE)" = kept ]; then
  pass "prod-id adds a missing line to an older .env.prod"
else
  bad "prod-id on an older .env.prod: $(cat "$sb/out")"
fi

# 23. failures change nothing: an id in capitals, a missing file, openssl
# rand failing
new_case
ENV_FILE="$sb/.env.prod"
awk '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-AAAAAAAAAAAA"; next } { print }' \
  "$root/.env.example" >"$ENV_FILE"
expect_fail "prod-id with an id in capitals" "<lowercase UUID>, alone on its line" keys prod-id
ENV_FILE="$sb/missing.env"
expect_fail "prod-id without .env.prod" "does not exist" keys prod-id
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
mkdir -p "$sb/shim"
printf '#!/bin/sh\ncase " $* " in *" rand "*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real" >"$sb/shim/openssl"
chmod +x "$sb/shim/openssl"
expect_fail "prod-id when openssl rand fails" "could not generate random bytes" env PATH="$sb/shim:$PATH" sh "$keys_script" prod-id

# 25. an id line written in a form Compose reads differently, or twice:
# prod-id, dev init and dev check stop, and nothing changes
U=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee
for form in "crlf|SUPERUSER_BOOTSTRAP_ID=$U\r" "quotes|SUPERUSER_BOOTSTRAP_ID=\"$U\"" \
  "trailing spaces|SUPERUSER_BOOTSTRAP_ID=$U   " "comment|SUPERUSER_BOOTSTRAP_ID=$U # superuser" \
  "export|export SUPERUSER_BOOTSTRAP_ID=$U" "spaces around =|SUPERUSER_BOOTSTRAP_ID = $U" \
  "empty with export|export SUPERUSER_BOOTSTRAP_ID="; do
  label=${form%%|*}
  new_case
  ENV_FILE="$sb/.env.prod"
  grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$root/.env.example" >"$ENV_FILE"
  printf '%b\n' "${form#*|}" >>"$ENV_FILE"
  expect_fail "prod-id with an id line ($label)" "alone on its line" keys prod-id
done
new_case
ENV_FILE="$sb/.env.prod"
grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$root/.env.example" >"$ENV_FILE"
printf 'SUPERUSER_BOOTSTRAP_ID=\nSUPERUSER_BOOTSTRAP_ID=%s\n' "$U" >>"$ENV_FILE"
expect_fail "prod-id with the id line twice" "appears 2 times" keys prod-id
new_case
grep -v '^SUPERUSER_BOOTSTRAP_ID=' "$root/.env.example" >"$ENV_FILE"
printf 'export SUPERUSER_BOOTSTRAP_ID=%s\n' "$U" >>"$ENV_FILE"
expect_fail "dev init with an export id line" "alone on its line" keys init
new_case
keys init
awk -v id="\"$U\"" '/^SUPERUSER_BOOTSTRAP_ID=/ { print "SUPERUSER_BOOTSTRAP_ID=" id; next } { print }' \
  "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "dev check with a quoted id" "alone on its line" keys check

# 25b. the variable set in the shell, even empty, overrides the file in
# Compose: prod-id and dev check stop
new_case
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
expect_fail "prod-id with the id set in the shell" "set in this shell" env SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-111111111111 sh "$keys_script" prod-id
expect_fail "prod-id with the id set empty in the shell" "set in this shell" env SUPERUSER_BOOTSTRAP_ID= sh "$keys_script" prod-id
new_case
keys init
expect_fail "dev check with the id set in the shell" "set in this shell" env SUPERUSER_BOOTSTRAP_ID=11111111-1111-4111-8111-111111111111 sh "$keys_script" check

# 26. a symbolic link as the env file: prod-id and dev init stop, the link and
# its target stay as they were
new_case
cp "$root/.env.example" "$sb/target.env"
ln -s target.env "$sb/.env.prod"
ENV_FILE="$sb/.env.prod"
expect_fail "prod-id on a symbolic link" "is a symbolic link" keys prod-id
if [ -L "$sb/.env.prod" ]; then pass "the link is kept"; else bad "the link was replaced"; fi
new_case
mv "$ENV_FILE" "$sb/target.env"
ln -s target.env "$ENV_FILE"
expect_fail "dev init on a symbolic link" "is a symbolic link" keys init

# 24. make init-prod writes the id into .env.prod, then leaves it alone; and
# make stops when .env.prod is missing
new_case
mkdir -p "$sb/infra/keys"
cp "$keys_script" "$sb/infra/keys/setup-env.sh"
cp "$root/Makefile" "$sb/Makefile"
cp "$root/.env.example" "$sb/.env.prod"
ENV_FILE="$sb/.env.prod"
if make -s -C "$sb" init-prod >"$sb/out" 2>&1 && [ -n "$(value_of SUPERUSER_BOOTSTRAP_ID)" ]; then
  before=$(sums)
  if make -s -C "$sb" init-prod >"$sb/out" 2>&1 && [ "$(sums)" = "$before" ]; then
    pass "make init-prod writes the id and leaves it alone on a second run"
  else
    bad "second make init-prod changed files or failed: $(cat "$sb/out")"
  fi
else
  bad "make init-prod did not write the id: $(cat "$sb/out")"
fi
rm "$sb/.env.prod"
expect_fail "make init-prod without .env.prod" "Missing env file" make -s -C "$sb" init-prod

# 27. make evaluate without a certificate: init-certs creates the pair, and
# the run then stops at the terminal check of vault-init-prod, after the
# volume check and before `vault operator init`
make_evaluate_without_a_certificate() {
  prod_case
  run_make evaluate
  if [ ! -s "$sb/infra/certs/cert.pem" ] || [ ! -s "$sb/infra/certs/key.pem" ]; then bad "make evaluate without a certificate: did not create the pair: $(cat "$sb/out")"; return; fi
  if [ "$rc" = 0 ]; then bad "make evaluate without a certificate: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "vault-init-prod needs a terminal" "$sb/out"; then bad "make evaluate without a certificate: the output does not hold 'vault-init-prod needs a terminal': $(cat "$sb/out")"; return; fi
  if grep -Fq "operator init" "$sb/docker.log"; then bad "make evaluate without a certificate: docker got 'operator init': $(cat "$sb/docker.log")"; return; fi
  if ! tail -1 "$sb/docker.log" | grep -Fq "volume ls"; then bad "make evaluate without a certificate: the last docker call is not 'volume ls': $(tail -n 1 "$sb/docker.log")"; return; fi
  pass "make evaluate creates the certificate and stops before the init without a terminal"
}
make_evaluate_without_a_certificate

# 28. make evaluate beside a prod database volume: vault-init-prod stops on
# the volume before it asks for a terminal, and does not initialize Vault
make_evaluate_beside_a_prod_database() {
  prod_case
  new_pair
  touch "$sb/has-volume"
  run_make evaluate
  if [ "$rc" = 0 ]; then bad "make evaluate beside a prod database volume: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "t_core" "$sb/out"; then bad "make evaluate beside a prod database volume: the output does not hold 't_core': $(cat "$sb/out")"; return; fi
  if grep -Fq "needs a terminal" "$sb/out"; then bad "make evaluate beside a prod database volume: the terminal check ran before the guard: $(cat "$sb/out")"; return; fi
  if grep -Fq "operator init" "$sb/docker.log"; then bad "make evaluate beside a prod database volume: docker got 'operator init': $(cat "$sb/docker.log")"; return; fi
  if ! tail -1 "$sb/docker.log" | grep -Fq "volume ls"; then bad "make evaluate beside a prod database volume: the last docker call is not 'volume ls': $(tail -n 1 "$sb/docker.log")"; return; fi
  pass "make evaluate does not initialize a Vault beside a prod database volume"
}
make_evaluate_beside_a_prod_database

# 29. make evaluate with a certificate: the pair stays as it is
make_evaluate_with_a_certificate() {
  prod_case
  new_pair
  before=$(pair_sum)
  run_make evaluate
  if ! grep -Fq "leaving them alone" "$sb/out"; then bad "make evaluate with a certificate: the output does not hold 'leaving them alone': $(cat "$sb/out")"; return; fi
  if [ "$before" != "$(pair_sum)" ]; then bad "make evaluate with a certificate: the pair changed"; return; fi
  pass "make evaluate keeps an existing certificate"
}
make_evaluate_with_a_certificate

# 30. make prod without a certificate: it still stops, does not create a
# pair and does not call docker
make_prod_stops_on_a_missing_certificate() {
  prod_case
  run_make prod
  if [ "$rc" = 0 ]; then bad "make prod without a certificate: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "Missing certificate" "$sb/out"; then bad "make prod without a certificate: the output does not hold 'Missing certificate': $(cat "$sb/out")"; return; fi
  if [ -s "$sb/infra/certs/cert.pem" ] || [ -s "$sb/infra/certs/key.pem" ]; then bad "make prod without a certificate: created a pair"; return; fi
  if [ -s "$sb/docker.log" ]; then bad "make prod without a certificate: called docker: $(cat "$sb/docker.log")"; return; fi
  pass "make prod stops on a missing certificate and does not create one"
}
make_prod_stops_on_a_missing_certificate

# 31. make vault-init-prod on an initialized vault beside its volume:
# it prints "Vault is already initialized"
make_vault_init_prod_on_an_initialized_vault_beside_its_volume() {
  prod_case
  new_pair
  touch "$sb/initialized" "$sb/has-volume"
  run_make vault-init-prod
  if [ "$rc" = 0 ]; then bad "make vault-init-prod on an initialized vault beside its volume: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "Vault is already initialized" "$sb/out"; then bad "make vault-init-prod on an initialized vault beside its volume: the output does not hold 'Vault is already initialized': $(cat "$sb/out")"; return; fi
  if grep -Fq "holds the data of an earlier Vault" "$sb/out"; then bad "make vault-init-prod on an initialized vault beside its volume: the output holds the volume data: $(cat "$sb/out")"; return; fi
  if grep -Fq "volume ls" "$sb/docker.log"; then bad "make vault-init-prod on an initialized vault beside its volume: docker ran the volume check: $(tail -n 1 "$sb/docker.log")"; return; fi
  pass "make vault-init-prod on an initialized vault beside its volume prints 'Vault is already initialized'"
}
make_vault_init_prod_on_an_initialized_vault_beside_its_volume

# chain_case <name> [<line>]: a fresh .env.prod from .env.example without the
# line of the name, and with the given line in its place
chain_case() {
  NAME="$1" replacement="${2:-}"
  new_case
  ENV_FILE="$sb/.env.prod"
  grep -v "^$NAME=" "$root/.env.example" > "$ENV_FILE"
  if [ "$replacement" != "" ]; then printf '%b\n' "${replacement}" >>"$ENV_FILE"; fi
}

# 32. a chain line that is missing, blank or not plain: prod-chain stops and
# names the setting, and no file changes
for var in $CHAIN_VARS; do
  chain_case "$var"
  expect_fail "prod-chain without $var" "$var is missing" keys prod-chain
  chain_case "$var" "$var="
  expect_fail "prod-chain with a blank $var" "$var is blank" keys prod-chain
done

var=BLOCKCHAIN_RPC_URL; url=http://rpc:8545
for form in "only spaces|$var=   " \
  "empty double quotes|$var=\"\"" \
  "empty single quotes|$var=''" \
  "quotes|$var=\"$url\"" \
  "export|export $var=$url" \
  "empty with export|export $var=" \
  "comment|$var=$url # rpc" \
  "spaces around =|$var = $url" \
  "crlf|$var=$url\r" \
  "empty with crlf|$var=\r" \
  "variable|$var=\$OTHER" \
  "variable with a default|$var=\${OTHER:-}"; do
  chain_case "$var" "${form#*|}"
  expect_fail "prod-chain with a chain line (${form%%|*})" "must be written as $var=" keys prod-chain
done
chain_case "$var" "$var=\n$var=$url"
expect_fail "prod-chain with a chain line twice" "$var appears 2 times" keys prod-chain

# 33. a chain variable set in the shell, even empty, overrides the file in
# Compose: prod-chain stops
new_case
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
expect_fail "prod-chain with a chain value set in the shell" "set in this shell" \
  env ANCHOR_CONTRACT_ADDRESS=0xabc sh "$keys_script" prod-chain
expect_fail "prod-chain with a chain value set empty in the shell" "set in this shell" \
  env ANCHOR_CONTRACT_ADDRESS= sh "$keys_script" prod-chain

# 34. the chain lines of .env.example: prod-chain exits 0
new_case
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
if keys prod-chain; then
  pass "prod-chain accepts the chain lines of .env.example"
else
  bad "prod-chain on the chain lines of .env.example: $(cat "$sb/out")"
fi

# 35. a chain line in quotes: the message names the setting and does not
# print the value
chain_line_in_quotes() {
  chain_case ANCHOR_WRITER_ADDRESS 'ANCHOR_WRITER_ADDRESS="s3cr3t-value-123"'
  rc=0
  keys prod-chain || rc=$?
  if [ "$rc" = 0 ]; then bad "prod-chain with a quoted value: exited 0"; return; fi
  if ! grep -Fq "ANCHOR_WRITER_ADDRESS" "$sb/out"; then bad "prod-chain with a quoted value: the message lacks the name: $(cat "$sb/out")"; return; fi
  if grep -Fq "s3cr3t-value-123" "$sb/out"; then bad "prod-chain with a quoted value: the message holds the value: $(cat "$sb/out")"; return; fi
  pass "prod-chain names the setting and does not print its value"
}
chain_line_in_quotes

# 36. make evaluate with a chain line missing or blank: check-chain-prod
# stops the target before it creates the certificate, changes .env.prod or
# calls docker
make_evaluate_stops_on_a_chain_line() {
  label="$1" rule="$2"
  prod_case
  awk "$rule" "$sb/.env.prod" >"$sb/env" && mv "$sb/env" "$sb/.env.prod"
  before=$(cksum "$sb/.env.prod")
  run_make evaluate
  if [ "$rc" = 0 ]; then bad "make evaluate with $label: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "ANCHOR_WRITER_ADDRESS" "$sb/out"; then bad "make evaluate with $label: the output does not hold 'ANCHOR_WRITER_ADDRESS': $(cat "$sb/out")"; return; fi
  if [ -s "$sb/docker.log" ]; then bad "make evaluate with $label: called docker: $(cat "$sb/docker.log")"; return; fi
  if [ -s "$sb/infra/certs/cert.pem" ]; then bad "make evaluate with $label: created the certificate"; return; fi
  if [ "$(cksum "$sb/.env.prod")" != "$before" ]; then bad "make evaluate with $label: changed .env.prod"; return; fi
  pass "make evaluate stops on $label before the certificate and before docker"
}

make_evaluate_stops_on_a_chain_line "a missing chain line" '/^ANCHOR_WRITER_ADDRESS=/ { next } { print }'
make_evaluate_stops_on_a_chain_line "a blank chain line" '/^ANCHOR_WRITER_ADDRESS=/ { print "ANCHOR_WRITER_ADDRESS="; next } { print }'

# 37. make prod with a blank chain line: the target does not run the chain
# check, and it stops at the terminal check of vault-unseal-prod
make_prod_does_not_check_the_chain_lines() {
  prod_case
  new_pair
  awk '/^ANCHOR_WRITER_ADDRESS=/ { print "ANCHOR_WRITER_ADDRESS="; next } { print }' "$sb/.env.prod" >"$sb/env" && mv "$sb/env" "$sb/.env.prod"
  run_make prod
  if ! grep -Fq "vault-unseal-prod needs a terminal" "$sb/out"; then bad "make prod with a blank chain line: the output does not hold 'vault-unseal-prod needs a terminal': $(cat "$sb/out")"; return; fi
  if grep -Fq "ANCHOR_WRITER_ADDRESS" "$sb/out"; then bad "make prod with a blank chain line: the output holds the name: $(cat "$sb/out")"; return; fi
  pass "make prod does not check the chain lines"
}
make_prod_does_not_check_the_chain_lines

probe_json() {
  jq -n --arg rpc "$1" --arg id "$(value_of BLOCKCHAIN_CHAIN_ID)" --arg contract "$(value_of ANCHOR_CONTRACT_ADDRESS)" --arg writer "$(value_of ANCHOR_WRITER_ADDRESS)" \
    '{services: {probe: {labels: {BLOCKCHAIN_RPC_URL: $rpc, BLOCKCHAIN_CHAIN_ID: $id, ANCHOR_CONTRACT_ADDRESS: $contract, ANCHOR_WRITER_ADDRESS: $writer}}}}' \
    > "$sb/probe.json"
}

chain_env() {
  keys prod-chain-env < "$sb/probe.json"
}

# 38. prod-chain-env compares each label with the plain line
new_case
ENV_FILE="$sb/.env.prod"
cp "$root/.env.example" "$ENV_FILE"
plain_value="$(value_of BLOCKCHAIN_RPC_URL)"
probe_json "$plain_value"
if chain_env; then
  pass "prod-chain-env accepts the values of .env.example"
else
  bad "prod-chain-env on the values of .env.example: $(cat "$sb/out")"
fi
nl='
'
chain_env_stops() {
  probe_json "$2"
  expect_fail "$1" "Compose does not use the plain line of BLOCKCHAIN_RPC_URL" chain_env
}

chain_env_stops "prod-chain-env with a blank label" ""
chain_env_stops "prod-chain-env with another value" "http://other:1"
if grep -Fq "http://other:1" "$sb/out"; then bad "prod-chain-env with another value: the message holds the value: $(cat "$sb/out")"; fi
chain_env_stops "prod-chain-env with a label of one space" " "
chain_env_stops "prod-chain-env with a part of the value" "http://"
chain_env_stops "prod-chain-env with a line break after the value" "$plain_value$nl"

jq -n --arg id "$(value_of BLOCKCHAIN_CHAIN_ID)" --arg contract "$(value_of ANCHOR_CONTRACT_ADDRESS)" --arg writer "$(value_of ANCHOR_WRITER_ADDRESS)" \
    '{services: {probe: {labels: {BLOCKCHAIN_CHAIN_ID: $id, ANCHOR_CONTRACT_ADDRESS: $contract, ANCHOR_WRITER_ADDRESS: $writer}}}}' \
    > "$sb/probe.json"
expect_fail "prod-chain-env with a missing label" "Could not read BLOCKCHAIN_RPC_URL" chain_env

# 39. make evaluate with a later line that replaces a chain value, or with
# a line that Compose cannot read: check-chain-prod asks the real Compose,
# and the target stops before it starts Vault, creates the certificate or
# changes .env.prod. The output does not hold the other value.
make_evaluate_stops_on_an_override() {
  label="$1" lines="$2" in_the_output="$3" not_in_the_output="${4:-}" to_remove="${5:-}"
  prod_case
  if [ -n "$to_remove" ]; then awk "$to_remove" "$sb/.env.prod" >"$sb/env" && mv "$sb/env" "$sb/.env.prod"; fi
  printf '%b\n' "$lines" >> "$sb/.env.prod"
  before=$(cksum  "$sb/.env.prod")
  run_make evaluate
  if [ "$rc" = 0 ]; then bad "make evaluate with $label: exited 0: $(cat "$sb/out")"; return; fi
  if ! grep -Fq "$in_the_output" "$sb/out"; then bad "make evaluate with $label: the output does not hold '$in_the_output': $(cat "$sb/out")"; return; fi
  if [ -n "$not_in_the_output" ] && grep -Fq "$not_in_the_output" "$sb/out"; then bad "make evaluate with $label: the output holds '$not_in_the_output': $(cat "$sb/out")"; return; fi
  if grep -Fq "up -d vault" "$sb/docker.log"; then bad "make evaluate with $label: reached 'up -d vault': $(cat "$sb/docker.log")"; return; fi
  if [ -s "$sb/infra/certs/cert.pem" ]; then bad "make evaluate with $label: created the certificate"; return; fi
  if [ "$(cksum "$sb/.env.prod")" != "$before" ]; then bad "make evaluate with $label: changed .env.prod"; return; fi
  pass "make evaluate stops on $label before Vault"
}
make_evaluate_stops_on_an_override "a later line 'NAME:'" "BLOCKCHAIN_RPC_URL:" "Compose does not use the plain line of BLOCKCHAIN_RPC_URL" "" ""
make_evaluate_stops_on_an_override "a later line 'NAME: value'" "BLOCKCHAIN_RPC_URL: http://other:1" "Compose does not use the plain line of BLOCKCHAIN_RPC_URL" "http://other:1" ""
make_evaluate_stops_on_an_override "a plain line inside a quoted value" 'AAA="x\nBLOCKCHAIN_RPC_URL=http://fake:1\n"' "Compose does not use the plain line of BLOCKCHAIN_RPC_URL" "" '/^BLOCKCHAIN_RPC_URL=/ { next } { print }'
make_evaluate_stops_on_an_override "a line that Compose cannot read" "\"BLOCKCHAIN_RPC_URL\"=s3cr3t-value-123" "Compose could not read" "s3cr3t-value-123" ""

# 20. the VMS and Core database passwords, which operator.sh writes into the
# dev Vault: a fresh init writes four different 48-digit hex values; an older
# .env.dev keeps the value its database was created with; check stops when
# one is missing
DB_VARS="VMS_DB_PASSWORD VMS_APP_DB_PASSWORD CORE_DB_PASSWORD CORE_TEST_DB_PASSWORD"
for var in $DB_VARS; do
  if ! ENV_FILE="$fresh/.env.dev" value_of "$var" | grep -Eq '^[0-9a-f]{48}$'; then
    bad "fresh init did not write a hex $var: $(ENV_FILE="$fresh/.env.dev" value_of "$var")"
  fi
done
distinct=$(for var in $DB_VARS; do printf '%s\n' "$(ENV_FILE="$fresh/.env.dev" value_of "$var")"; done | sort -u | wc -l)
if [ "$distinct" -eq 4 ]; then
  pass "fresh init writes four different database passwords"
else
  bad "fresh init wrote $distinct different values for the four database passwords"
fi
# the ELK passwords (infra/elk/README.md, Access): four more different hex values
ELK_VARS="ELASTIC_PASSWORD KIBANA_SYSTEM_PASSWORD LOGSTASH_ES_PASSWORD KIBANA_ADMIN_PASSWORD"
for var in $ELK_VARS; do
  if ! ENV_FILE="$fresh/.env.dev" value_of "$var" | grep -Eq '^[0-9a-f]{48}$'; then
    bad "fresh init did not write a hex $var: $(ENV_FILE="$fresh/.env.dev" value_of "$var")"
  fi
done
distinct=$(for var in $DB_VARS $ELK_VARS; do printf '%s\n' "$(ENV_FILE="$fresh/.env.dev" value_of "$var")"; done | sort -u | wc -l)
if [ "$distinct" -eq 8 ]; then
  pass "fresh init writes four ELK passwords, different from each other and from the database ones"
else
  bad "fresh init wrote $distinct different values for the eight database and ELK passwords"
fi
new_case
printf 'VMS_DB_PASSWORD=changeme\nVMS_APP_DB_PASSWORD=changeme\nCORE_DB_PASSWORD=changeme\n' >>"$ENV_FILE"
if keys init && [ "$(value_of VMS_DB_PASSWORD)" = changeme ] && [ "$(value_of VMS_APP_DB_PASSWORD)" = changeme ] \
  && [ "$(value_of CORE_DB_PASSWORD)" = changeme ]; then
  pass "init keeps the database passwords of an older .env.dev"
else
  bad "init changed an older database password: $(cat "$sb/out")"
fi
if value_of CORE_TEST_DB_PASSWORD | grep -Eq '^[0-9a-f]{48}$'; then
  pass "init adds CORE_TEST_DB_PASSWORD to an older .env.dev that has no line for it"
else
  bad "init did not add CORE_TEST_DB_PASSWORD to an older .env.dev: $(value_of CORE_TEST_DB_PASSWORD)"
fi
grep -v '^VMS_APP_DB_PASSWORD=' "$ENV_FILE" >"$sb/env" && mv "$sb/env" "$ENV_FILE"
expect_fail "check with the VMS app password missing" "VMS_APP_DB_PASSWORD is empty or missing" keys check

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else echo "RESULT: $fails failed" >&2; exit 1; fi
