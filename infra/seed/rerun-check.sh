#!/bin/sh
# `make test-seed-rerun`: checks on the running dev stack that a rerun of the
# seed keeps closed motions only while they are real (docs/OPERATIONS.md, Seed).
# Takes about 8 minutes. Like `make seed-reset`, it deletes Core's dev
# database, and it restarts anvil and the dev stack. Dev only: it refuses
# before its first step unless the running core-backend has
# NODE_ENV=development, and it stops at the first failed check, so a
# later step (restart, stop, reset) never runs on a state it did not expect.
#
#   1. make seed-reset           the 3 closed motions are voted and checked
#   2. make seed                 a rerun keeps all 3, after checking each result
#   3. restart anvil, make seed  the rerun stops: the decisions are gone from
#                                the chain; the message names both ways back
#   4. make stop-dev && make dev-detach && make seed-reset
#                                the way back the message names works
#
# Each step prints PASS or FAIL; the outputs stay in a folder it names.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
make=${MAKE:-make}
logs=$(mktemp -d "${TMPDIR:-/tmp}/seed-rerun.XXXXXX")
failed=0

dc() {
  docker compose -f "$root/docker-compose.base.yml" -f "$root/docker-compose.dev.yml" \
    --env-file "$root/.env.example" --env-file "$root/.env.dev" "$@"
}

fail() { printf 'error: %s\n' "$1" >&2; exit 1; }

# Runs a step's command; its output goes to $logs/<name>.log, its exit code
# to $logs/<name>.rc.
run() {
  name=$1
  shift
  printf '\n== %s: %s\n' "$name" "$*"
  rc=0
  (cd "$root" && "$@") >"$logs/$name.log" 2>&1 </dev/null || rc=$?
  printf '%s\n' "$rc" >"$logs/$name.rc"
}

# check <name> <description> <want rc: 0 | nonzero> <pattern>...: every
# pattern (grep -E) must occur in the step's output.
check() {
  name=$1 what=$2 want=$3
  shift 3
  rc=$(cat "$logs/$name.rc")
  ok=yes
  case $want in
    0) [ "$rc" -eq 0 ] || ok=no ;;
    nonzero) [ "$rc" -ne 0 ] || ok=no ;;
  esac
  for pattern in "$@"; do
    status=0
    grep -Eq -- "$pattern" "$logs/$name.log" || status=$?
    [ "$status" -le 1 ] || fail "cannot read $logs/$name.log"
    if [ "$status" -eq 1 ]; then
      ok=no
      printf '   missing: %s\n' "$pattern"
    fi
  done
  if [ "$ok" = yes ]; then
    printf 'PASS %s (exit %s)\n' "$what" "$rc"
  else
    printf 'FAIL %s (exit %s, want %s); output: %s\n' "$what" "$rc" "$want" "$logs/$name.log"
    tail -5 "$logs/$name.log"
    failed=$((failed + 1))
  fi
}

closed='closed Sonnenhof 12: (Install bike racks as CLOSED_YES|Replace the lift as CLOSED_NO|Add solar panels as CANCELLED_NO_QUORUM), result and receipt checked'
kept='kept Sonnenhof 12: (Install bike racks: CLOSED_YES|Replace the lift: CLOSED_NO|Add solar panels: CANCELLED_NO_QUORUM), its decision is on the chain, result and receipt checked'

# Stops before the next step once a check has failed: each step relies on
# the one before it.
gate() {
  [ "$failed" -eq 0 ] && return 0
  printf '\n%s check(s) failed; stopping before %s. Outputs in %s\n' "$failed" "$1" "$logs" >&2
  exit 1
}

# Counts the lines of the 3 closed motions: all 3 must be there.
three() {
  status=0
  count=$(grep -Ec -- "$2" "$logs/$1.log") || status=$?
  [ "$status" -le 1 ] || fail "cannot read $logs/$1.log"
  if [ "$count" -ne 3 ]; then
    printf 'FAIL %s: %s of 3 motions; output: %s\n' "$1" "$count" "$logs/$1.log"
    failed=$((failed + 1))
  else
    printf 'PASS %s: all 3 motions\n' "$1"
  fi
}

dc exec -T core-backend true </dev/null >/dev/null 2>&1 \
  || fail "the dev core-backend is not running. Start dev with 'make dev-detach' first."
node_env=$(dc exec -T core-backend printenv NODE_ENV </dev/null 2>/dev/null) || node_env=""
[ "$node_env" = development ] \
  || fail "the running core-backend is not the dev one (NODE_ENV=${node_env:-unset}); nothing was changed. This check runs on dev only: start dev with 'make dev-detach' first."
printf 'Outputs in %s\n' "$logs"

run 1-reset "$make" seed-reset
check 1-reset "a fresh seed votes and checks the 3 closed motions" 0 'seed: the motions are open'
three 1-reset "$closed"
gate "the rerun"

run 2-rerun "$make" seed
check 2-rerun "a rerun keeps them" 0
three 2-rerun "$kept"
gate "the anvil restart"

run 3-restart dc restart anvil
check 3-restart "anvil restarted on its own" 0
gate "the rerun after the restart"
run 3-rerun "$make" seed
check 3-rerun "a rerun after the restart stops and names both ways back" nonzero \
  'its decision is not on the chain' "make seed-reset" "make stop-dev && make dev-detach"
gate "the way back (stop, start, reset)"

run 4-stop "$make" stop-dev
check 4-stop "make stop-dev" 0
gate "the dev start"
run 4-start "$make" dev-detach
check 4-start "make dev-detach deploys the contract again" 0
gate "the reset"
run 4-reset "$make" seed-reset
check 4-reset "make seed-reset then seeds again" 0
three 4-reset "$closed"

if [ "$failed" -ne 0 ]; then
  printf '\n%s check(s) failed; outputs in %s\n' "$failed" "$logs" >&2
  exit 1
fi
printf '\nAll checks passed; outputs in %s\n' "$logs"
