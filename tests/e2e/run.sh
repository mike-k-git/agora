#!/bin/sh
# Runs the flow tests against the stack that `sh tests/e2e/stack.sh up` started.
#
#   sh tests/e2e/run.sh        every case check, then the journey
#   sh tests/e2e/run.sh flow   the journey only
#
# The report goes to tests/e2e/report.md. Exits non-zero when any check fails or
# is blocked.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
base=${XDG_CACHE_HOME:-$HOME/.cache}/agora-e2e
state=$base/stack.env
mode=${1:-all}

[ -f "$state" ] || { echo "error: no stack settings at $state; run: sh tests/e2e/stack.sh up" >&2; exit 1; }
ca=$(sed -n 's/^E2E_CA=//p' "$state")
if [ -z "$ca" ] || [ ! -f "$ca" ]; then echo "error: the stack's CA certificate is missing ($ca); run: sh tests/e2e/stack.sh up" >&2; exit 1; fi
commit=$(sed -n 's/^E2E_COMMIT=//p' "$state")
case "$mode" in
  all | flow) ;;
  *) echo "usage: sh tests/e2e/run.sh [flow]" >&2; exit 2 ;;
esac

E2E_RESULTS=$base/results.jsonl
export E2E_RESULTS NODE_EXTRA_CA_CERTS="$ca"
: > "$E2E_RESULTS"

# Checks share one database and reset it, so files and tests run one at a time.
status=0
if [ "$mode" = all ]; then
  node --test --test-concurrency=1 "$here"/steps/*.test.mjs || status=$?
fi
node --test --test-concurrency=1 "$here/flow.test.mjs" || status=$?

# The stack runs the clone's revision; the tests and tests/CASES.md run from this
# working tree. The report names both and says when they may differ.
tests_full=$(git -C "$here" rev-parse HEAD)
source="stack ${commit:-unknown}, tests $(git -C "$here" rev-parse --short HEAD)"
# The clone abbreviates on its own, so compare its short id with the full one
case "$tests_full" in
  "${commit:-none}"*) ;;
  *) source="$source (different revisions)" ;;
esac
changes=$(git -C "$here" status --porcelain -- "$here/..")
[ -z "$changes" ] || source="$source, with uncommitted changes under tests/"
node "$here/report.mjs" "$E2E_RESULTS" "$here/report.md" "$source"
printf '\nreport written to %s\n' "$here/report.md"
exit "$status"
