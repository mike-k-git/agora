#!/bin/sh
# Tests of the Vault wait in infra/vault/setup.sh. Each case pipes the
# script into a temporary container of the Vault image.
#
#   1. A listener that never answers: the setup must report only "Vault
#      is not active" and exit 1 after 29 to 35 s.
#   2. A stub vault that answers false twice, then true: the setup must
#      not write before true.
#
# Needs docker, unlike infra/keys/tests/run.sh. Run with `make test-init`.

set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
fail() {
  echo "error: $*" >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || fail "docker is required for the vault tests"

image_of() {
  found=$(awk -v s="  $1:" '$0 == s { f = 1; next } f && /^  [a-z]/ { f = 0 } f && $1 == "image:" { print $2; exit }' "$root/docker-compose.base.yml")
  [ -n "$found" ] || fail "no image for the service $1 in docker-compose.base.yml"
  echo "$found"
}

vault_image=$(image_of vault)

# Not "agora-...": the Filebeat of a running stack does not collect them.
vault_name="vault-test"
work=$(mktemp -d)
cleanup() {
  docker rm -f "$vault_name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
docker rm -f "$vault_name" >/dev/null 2>&1 || true

pass() { printf 'PASS  %s\n' "$1"; }
bad() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}
fails=0

docker run -d --name "$vault_name" --entrypoint sleep "$vault_image" 60 >/dev/null

# ---- 1. A listener that never answers ----------------------------------

docker exec -d "$vault_name" sh -c 'sleep 300 2>/dev/null | nc -l -p 8299 >/dev/null 2>&1 &'
t0=$(date +%s)
if docker exec -i -e VAULT_ADDR="http://127.0.0.1:8299" "$vault_name" sh <"$root/infra/vault/setup.sh" >"$work/out" 2>"$work/err"; then
  rc=0
else
  rc="$?"
fi
elapsed=$(($(date +%s) - t0))
if [ "$rc" -eq 1 ] && [ "$(cat "$work/err")" = "Vault is not active" ] && [ "$elapsed" -ge 29 ] && [ "$elapsed" -le 35 ]; then
  pass "the wait stops after 30 s when Vault does not answer"
else
  bad "no answer: rc $rc, $elapsed s, stderr $(cat "$work/err")"
fi

# ---- 2. A stub vault that answers false twice --------------------------

docker exec -i "$vault_name" sh -c 'mkdir /tmp/stub && cat > /tmp/stub/vault && chmod +x /tmp/stub/vault' <<'EOF'
#!/bin/sh
echo "$*" >> /tmp/stub/log
case "$1" in
read)
  n=$(($(cat /tmp/stub/n 2>/dev/null || echo 0) + 1))
  echo "$n" > /tmp/stub/n
  if [ "$n" -lt 3 ]; then
    echo "false"
  else
    echo "true"
  fi
  ;;
*) exit 1 ;;
esac
EOF
docker exec -i "$vault_name" sh -c 'PATH="/tmp/stub:$PATH" exec sh' <"$root/infra/vault/setup.sh" >"$work/out" 2>"$work/err" || true
docker exec "$vault_name" cat /tmp/stub/log >"$work/log" 2>/dev/null || true
first3=$(head -n 3 "$work/log" | cut -d' ' -f1 | tr '\n' ' ')
fourth=$(sed -n '4p' "$work/log" | cut -d' ' -f1)
if [ "$first3" = "read read read " ] && [ -n "$fourth" ] && [ "$fourth" != read ]; then
  pass "the setup writes only after is_self is true"
else
  bad "false, then true: the stub log is $(cat "$work/log")"
fi

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else
  echo "RESULT: $fails failed" >&2
  exit 1
fi
