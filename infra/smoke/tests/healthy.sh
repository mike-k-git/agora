#!/bin/sh
# Tests of the health wait in infra/smoke/healthy.sh. A temporary
# container of the Vault image has a healthcheck that fails until the
# file /tmp/ok exists.
#
#   1. The check never passes: the wait must exit 1 after 4 to 8 s and
#      report "health-test did not answer within 4 s".
#   2. Docker reports the container as unhealthy, and the check passes
#      later: the wait must still run after 3 s, then exit 0.
#   3. The docker command does not return: the wait must exit 1 after
#      2 to 4 s, report "health-test did not answer within 2 s" and
#      not leave the command.
#   4. The check passes after the deadline, and the wait reads it late:
#      the wait must exit 1 and report "health-test did not answer
#      within 1 s".
#
# Needs docker. Run with `make test-init`.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
fail() {
  echo "error: $*" >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || fail "docker is required for the health wait test"

image_of() {
  found=$(awk -v s="  $1:" '$0 == s { f = 1; next } f && /^  [a-z]/ { f = 0 } f && $1 == "image:" { print $2; exit }' "$root/docker-compose.base.yml")
  [ -n "$found" ] || fail "no image for the service $1 in docker-compose.base.yml"
  echo "$found"
}

pass() { printf 'PASS  %s\n' "$1"; }
bad() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}
fails=0
image=$(image_of vault)
name="health-test"
work=$(mktemp -d)

cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  if [ -f "$work/stub.pid" ]; then
    kill "$(cat "$work/stub.pid")" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
docker rm -f "$name" >/dev/null 2>&1 || true

docker run -d --name "$name" --entrypoint sleep \
  --health-cmd 'test -f /tmp/ok' \
  --health-interval 1s --health-timeout 1s --health-retries 1 --health-start-period 0s \
  "$image" 120 >/dev/null

state() {
  docker inspect -f '{{.State.Health.Status}}' "$name"
}

i=0
while [ "$(state)" != "unhealthy" ]; do
  if [ "$i" -eq 10 ]; then fail "the stand-in did not get unhealthy"; fi
  sleep 1
  i=$((i + 1))
done

# ---- 1. The deadline: the check never passes
t0=$(date +%s)
if "$root/infra/smoke/healthy.sh" "$name" 4 >"$work/out" 2>"$work/err"; then
  rc=0
else
  rc="$?"
fi
elapsed=$(($(date +%s) - t0))
if [ "$rc" -eq 1 ] && [ "$(cat "$work/err")" = "health-test did not answer within 4 s" ] && [ "$elapsed" -ge 4 ] && [ "$elapsed" -le 8 ]; then
  pass "the wait stops at its deadline when the check never passes"
else
  bad "the wait did not stop at its deadline when the check never passes: rc $rc, $elapsed s, stderr $(cat "$work/err")"
fi

# ---- 2. The recovery: unhealthy, then healthy
if [ "$(state)" != "unhealthy" ]; then
  bad "the recovery: the stand-in is $(state) before the wait"
else
  "$root/infra/smoke/healthy.sh" "$name" 20 >"$work/out" 2>"$work/err" &
  pid=$!
  sleep 3
  if ! kill -0 "$pid" 2>/dev/null; then
    bad "the wait ended at unhealthy"
  else
    docker exec "$name" touch "/tmp/ok"
    if wait "$pid"; then
      rc=0
    else
      rc="$?"
    fi
    if [ "$rc" -eq 0 ]; then
      pass "the wait passes after an unhealthy container recovers"
    else
      bad "the wait did not pass after an unhealthy container recovers: rc $rc, stderr $(cat "$work/err")"
    fi
  fi
fi

# ---- 3. The stuck inspect: docker does not return

mkdir "$work/bin"
cat >"$work/bin/docker" <<EOF
echo "\$$" > "$work/stub.pid"
exec sleep 30
EOF
chmod +x "$work/bin/docker"
t0=$(date +%s)
if PATH="$work/bin:$PATH" "$root/infra/smoke/healthy.sh" "$name" 2 >"$work/out" 2>"$work/err"; then
  rc=0
else
  rc="$?"
fi
elapsed=$(($(date +%s) - t0))
if [ ! -f "$work/stub.pid" ]; then
  bad "the stand-in did not run"
else
  pid=$(cat "$work/stub.pid")
  left=yes
  i=0
  while [ "$i" -lt 20 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then
      left=no
      break
    fi
    sleep 0.1
    i=$((i + 1))
  done
  if [ "$rc" -eq 1 ] && [ "$(cat "$work/err")" = "health-test did not answer within 2 s" ] && [ "$elapsed" -ge 2 ] && [ "$elapsed" -le 4 ] && [ "$left" = no ]; then
    pass "the wait stops at its deadline when the stand-in did not answer"
  else
    bad "the wait did not stop at its deadline when the stand-in did not answer: rc $rc, $elapsed s, stderr $(cat "$work/err"), left $left"
  fi
fi

# ---- 4. The late success
real=$(command -v sleep)
mkdir "$work/late"
cat >"$work/late/docker" <<EOF
#!/bin/sh
"$real" 1.2
echo "healthy"
EOF
cat >"$work/late/sleep" <<EOF
#!/bin/sh
if [ "\$1" = 0.2 ]; then
  exec "$real" 3
else
  exec "$real" "\$@"
fi
EOF
chmod +x "$work/late/docker"
chmod +x "$work/late/sleep"
if PATH="$work/late:$PATH" "$root/infra/smoke/healthy.sh" "$name" 1 >"$work/out" 2>"$work/err"; then
  rc=0
else
  rc="$?"
fi
if [ "$rc" -eq 1 ] && [ "$(cat "$work/err")" = "health-test did not answer within 1 s" ]; then
  pass "the wait fails when the check passes after the deadline"
else
  bad "the wait passed a check that passed after the deadline: rc $rc, stderr $(cat "$work/err")"
fi

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else
  echo "RESULT: $fails failed" >&2
  exit 1
fi
