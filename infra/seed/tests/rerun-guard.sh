#!/bin/sh
# Tests of the guards in infra/seed/rerun-check.sh and of `make stop-dev`,
# without a stack: docker and make are stand-ins that log each call and answer
# as the case needs.
#
#   1. core-backend runs with NODE_ENV=production: the check refuses before
#      its first step; no make call, no docker call but the two checks.
#   2. NODE_ENV is not set: the same.
#   3. the first `make seed-reset` fails: the check stops there; no rerun,
#      no anvil restart, no stop, no start.
#   4. the rerun after the anvil restart passes when it should stop: the
#      check stops before the way back; no stop, no start, no reset.
#   5. every step answers as expected: the check passes and stops dev with
#      `make stop-dev`, never `make stop`.
#   6-9. the real `make stop-dev` (only docker is a stand-in): with Core in
#      production, with NODE_ENV not set, or with Core not running, it
#      refuses and never reaches `docker compose stop`; with Core in
#      development, it stops.
#
# Run with `make test-seed-guard`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-seed-guard.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

mkdir "$work/bin"
cat >"$work/bin/docker" <<'EOF'
#!/bin/sh
printf 'docker %s\n' "$*" >>"$CALLS"
case $* in
  *"exec -T core-backend true"*)
    [ -z "${FAKE_NOT_RUNNING:-}" ] || exit 1 ;;
  *"exec -T core-backend printenv NODE_ENV"*)
    [ -n "${FAKE_NODE_ENV:-}" ] || exit 1
    printf '%s\n' "$FAKE_NODE_ENV" ;;
esac
exit 0
EOF
cat >"$work/bin/make" <<'EOF'
#!/bin/sh
printf 'make %s\n' "$*" >>"$CALLS"
count=$(grep -c "^make $1\$" "$CALLS") || [ "$?" -le 1 ] || exit 2
step="$1#$count"
[ "$step" = "${FAKE_FAIL_AT:-}" ] && { echo "stand-in: $step fails"; exit 1; }
closed() {
  echo 'seed: the motions are open'
  echo 'closed Sonnenhof 12: Install bike racks as CLOSED_YES, result and receipt checked'
  echo 'closed Sonnenhof 12: Replace the lift as CLOSED_NO, result and receipt checked'
  echo 'closed Sonnenhof 12: Add solar panels as CANCELLED_NO_QUORUM, result and receipt checked'
}
case $step in
  seed-reset#*) closed ;;
  seed#1)
    for m in 'Install bike racks: CLOSED_YES' 'Replace the lift: CLOSED_NO' 'Add solar panels: CANCELLED_NO_QUORUM'; do
      echo "kept Sonnenhof 12: $m, its decision is on the chain, result and receipt checked"
    done ;;
  seed#2)
    [ "${FAKE_RERUN_PASSES:-}" = yes ] && exit 0
    echo "Sonnenhof 12: Install bike racks: its decision is not on the chain (invalid_decision_chain_evidence); was anvil restarted since the seed? Run 'make seed-reset' to start over. If anvil was restarted on its own, its contract is gone too: run 'make stop-dev && make dev-detach' to deploy it again, then 'make seed-reset'."
    exit 1 ;;
esac
exit 0
EOF
chmod +x "$work/bin/docker" "$work/bin/make"

# case <name> [VAR=value]...: runs the check with the stand-ins; its exit code
# goes to $work/<name>.rc, its output to $work/<name>.out, the calls to
# $work/<name>.calls.
case_run() {
  name=$1
  shift
  : >"$work/$name.calls"
  rc=0
  env CALLS="$work/$name.calls" PATH="$work/bin:$PATH" MAKE="$work/bin/make" TMPDIR="$work" "$@" \
    sh "$root/infra/seed/rerun-check.sh" >"$work/$name.out" 2>&1 </dev/null || rc=$?
  printf '%s\n' "$rc" >"$work/$name.rc"
}

# has <name> <pattern>: 0 when the calls of <name> hold a line matching it
has() {
  rc=0
  grep -Eq -- "$2" "$work/$1.calls" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on $work/$1.calls" >&2; exit 1; }
  return "$rc"
}
said() {
  rc=0
  grep -Fq -- "$2" "$work/$1.out" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on $work/$1.out" >&2; exit 1; }
  return "$rc"
}
show() { sed 's/^/      /' "$work/$1.out" "$work/$1.calls"; }

# Only the running check and the NODE_ENV read may reach docker.
only_checks() {
  has "$1" '^make ' && return 1
  has "$1" '^docker .* (restart|stop|rm|up|down|run) ' && return 1
  has "$1" '^docker .*exec -T core-backend printenv NODE_ENV$'
}

refused() {
  name=$1 want=$2
  if [ "$(cat "$work/$name.rc")" -ne 0 ] && said "$name" "$want" && only_checks "$name"; then
    pass "$name: refused before any change"
  else
    bad "$name: should exit before any change, with \"$want\""
    show "$name"
  fi
}

case_run prod FAKE_NODE_ENV=production
refused prod "NODE_ENV=production"

case_run unset
refused unset "NODE_ENV=unset"

case_run reset-fails FAKE_NODE_ENV=development FAKE_FAIL_AT=seed-reset#1
if [ "$(cat "$work/reset-fails.rc")" -ne 0 ] && ! has reset-fails '^make seed$' \
  && ! has reset-fails ' restart ' && ! has reset-fails '^make (stop|stop-dev|dev-detach)$'; then
  pass "reset-fails: stops after the failed seed-reset"
else
  bad "reset-fails: should stop after the failed seed-reset"
  show reset-fails
fi

case_run rerun-passes FAKE_NODE_ENV=development FAKE_RERUN_PASSES=yes
if [ "$(cat "$work/rerun-passes.rc")" -ne 0 ] && has rerun-passes ' restart anvil$' \
  && ! has rerun-passes '^make (stop|stop-dev|dev-detach)$' \
  && [ "$(grep -c '^make seed-reset$' "$work/rerun-passes.calls")" -eq 1 ]; then
  pass "rerun-passes: stops before the way back"
else
  bad "rerun-passes: should stop before the way back"
  show rerun-passes
fi

case_run all-pass FAKE_NODE_ENV=development
if [ "$(cat "$work/all-pass.rc")" -eq 0 ] && has all-pass '^make stop-dev$' && ! has all-pass '^make stop$' \
  && has all-pass '^make dev-detach$' && [ "$(grep -c '^make seed-reset$' "$work/all-pass.calls")" -eq 2 ]; then
  pass "all-pass: passes and stops dev with make stop-dev"
else
  bad "all-pass: should pass and use make stop-dev"
  show all-pass
fi

# The real `make stop-dev`: only docker is a stand-in, make is the real one.
mkdir "$work/docker-only"
ln -s "$work/bin/docker" "$work/docker-only/docker"

stop_run() {
  name=$1
  shift
  : >"$work/$name.calls"
  rc=0
  env CALLS="$work/$name.calls" PATH="$work/docker-only:$PATH" "$@" \
    make --no-print-directory -C "$root" stop-dev >"$work/$name.out" 2>&1 </dev/null || rc=$?
  printf '%s\n' "$rc" >"$work/$name.rc"
}

stop_refused() {
  name=$1 want=$2
  if [ "$(cat "$work/$name.rc")" -ne 0 ] && said "$name" "$want" && said "$name" "make stop" \
    && ! has "$name" '^docker compose .* stop$'; then
    pass "$name: make stop-dev refused, nothing stopped"
  else
    bad "$name: make stop-dev should refuse before docker compose stop, with \"$want\""
    show "$name"
  fi
}

stop_run stop-dev-prod FAKE_NODE_ENV=production
stop_refused stop-dev-prod "NODE_ENV=production"

stop_run stop-dev-unset
stop_refused stop-dev-unset "NODE_ENV=unset"

stop_run stop-dev-down FAKE_NOT_RUNNING=yes
stop_refused stop-dev-down "core-backend is not running"

stop_run stop-dev-dev FAKE_NODE_ENV=development
if [ "$(cat "$work/stop-dev-dev.rc")" -eq 0 ] && has stop-dev-dev '^docker compose .* stop$'; then
  pass "stop-dev-dev: make stop-dev stops dev"
else
  bad "stop-dev-dev: make stop-dev should stop dev"
  show stop-dev-dev
fi

if [ "$fails" -ne 0 ]; then
  printf '%s case(s) failed\n' "$fails" >&2
  exit 1
fi
echo "All seed rerun guard cases passed"
