#!/bin/sh
# Tests for infra/nginx/action-id.sh, the Server Action id lookup of the rate
# limit smoke test, on saved excerpts of real builds: action-id-dev.js (the
# long references of `next dev`) and action-id-prod.js (the minified ones of
# `next build`, chained with commas). Needs no running stack, so it runs the
# same on Linux (GNU grep) and macOS (BSD grep). Run with
# `sh infra/nginx/tests/action-id.sh`, or `make test-rate-limit`.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
script="$here/../action-id.sh"
dev="$here/action-id-dev.js"
prod="$here/action-id-prod.js"
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-action-id-tests.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

# expect_id <name> <js-file> <id>: exit 0 and exactly that id
expect_id() {
  if out=$(sh "$script" "$1" "$2" 2>"$work/err"); then
    if [ "$out" = "$3" ]; then
      pass "$(basename "$2"): $1 → $3"
    else
      bad "$(basename "$2"): $1: got '$out', expected $3"
    fi
  else
    rc=$?
    bad "$(basename "$2"): $1: exit $rc: $(cat "$work/err")"
  fi
}

# expect_exit <case> <code> <text in the message> <args...>; the script runs
# with $script_path as its PATH (the test's own grep stays the real one)
script_path=$PATH
expect_exit() {
  case_name=$1 code=$2 text=$3
  shift 3
  rc=0
  PATH=$script_path sh "$script" "$@" >"$work/out" 2>"$work/err" || rc=$?
  if [ "$rc" != "$code" ]; then bad "$case_name: exit $rc, expected $code: $(cat "$work/err")"; return; fi
  if ! grep -q -- "$text" "$work/err"; then bad "$case_name: message lacks '$text': $(cat "$work/err")"; return; fi
  if [ -s "$work/out" ]; then bad "$case_name: printed an id: $(cat "$work/out")"; return; fi
  pass "$case_name"
}

expect_id login "$dev" 40ad52a1dfa5e2f21df62c85406bc4b2756a0ee3b5
expect_id register "$dev" 40b3d39396dcfa1e8f861aacdada0224230e6173c2
expect_id login "$prod" 40ad81eb7864fff20061dad8f5e3b891d85f0a5a5a
expect_id register "$prod" 401ce489db519bf8f8907d3034be43dc6b64e05490

expect_exit "an action the JS doesn't have: exit 1" 1 "found: none" no-such-action "$dev"

# Both builds together hold two different login ids.
cat "$dev" "$prod" >"$work/both.js"
expect_exit "two different ids for one name: exit 1" 1 "expected one id" login "$work/both.js"

expect_exit "an unreadable file: exit 2" 2 "cannot read" login "$work/missing.js"

# A grep that fails the way BSD grep does on an expression it rejects
# ("maximum repetition exceeds 255", exit 2) must stop the lookup, not read
# as "no match".
mkdir "$work/bin"
printf '#!/bin/sh\necho "grep: maximum repetition exceeds 255" >&2\nexit 2\n' >"$work/bin/grep"
chmod +x "$work/bin/grep"
script_path="$work/bin:$PATH"
expect_exit "grep exit 2 is an error, not no match: exit 2" 2 "failed (exit 2)" login "$dev"

if [ "$fails" -ne 0 ]; then
  printf 'action-id: %s check(s) failed\n' "$fails" >&2
  exit 1
fi
printf 'action-id: all checks passed\n'
