#!/bin/sh
# Tests for the first-time setup and the checks run before every start:
# infra/keys/dev-keys.sh (init, check), infra/certs/check-certs.sh and the
# `make init-certs` step. Each case runs in its own temporary folder; nothing
# of the working copy is read or changed except the scripts under test.
# Needs openssl, make and awk. Run with `make test-init`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
keys_script="$root/infra/keys/dev-keys.sh"
certs_script="$root/infra/certs/check-certs.sh"
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-init-tests.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0
n=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

# new_case: a fresh folder with a copy of .env.example as .env.dev
new_case() {
  n=$((n + 1))
  sb="$work/$n"
  mkdir -p "$sb/keys" "$sb/infra/certs"
  cp "$root/.env.example" "$sb/.env.dev"
  export KEYS_DIR="$sb/keys" ENV_FILE="$sb/.env.dev" CERTS_DIR="$sb/infra/certs"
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
expect_fail "check with a superuser id in capitals" "not a lowercase UUID" keys check

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else echo "RESULT: $fails failed" >&2; exit 1; fi
