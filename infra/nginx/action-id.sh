#!/bin/sh
# Prints the id of the Server Action exported as <name>, read from the built
# JS of a page (the chunks it loads, concatenated in <js-file>). Each
# reference ends with its export name:
# createServerReference("<id>", callServer, void 0, findSourceMapURL, "login").
# The prod build chains references with commas, so the JS is cut before each
# one and only that reference's own arguments, up to its ")", are read.
# Exits 1 unless exactly one id is found, 2 on any other error. Portable to
# BSD grep (macOS): no repetition count above 255, and grep's exit 2 (a bad
# expression, an unreadable file) is never read as "no match".
# Its test: infra/nginx/tests/action-id.sh.
set -eu

[ $# -eq 2 ] || { echo "usage: $0 <name> <js-file>" >&2; exit 2; }
name=$1
js=$2
[ -r "$js" ] || { echo "error: cannot read $js" >&2; exit 2; }

tmp=$(mktemp -d "${TMPDIR:-/tmp}/action-id.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

# grep, with "no match" (exit 1) as an empty result and anything above as an
# error.
search() {
  rc=0
  grep "$@" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep $* failed (exit $rc)" >&2; exit 2; }
}

awk '{ gsub(/createServerReference/, "\ncreateServerReference"); print }' "$js" >"$tmp/split"
search -o -E '^createServerReference[^(]{0,40}\("[0-9a-f]{40,}"[^)]*\)' "$tmp/split" >"$tmp/refs"
search -E "\"$name\"\)\$" "$tmp/refs" >"$tmp/named"
search -o -E '"[0-9a-f]{40,}"' "$tmp/named" >"$tmp/quoted"
ids=$(tr -d '"' <"$tmp/quoted" | sort -u)

case "$ids" in
  '' | *"
"*)
    echo "error: expected one id for the Server Action $name, found: $(printf '%s' "${ids:-none}" | tr '\n' ' ')" >&2
    exit 1
    ;;
esac
printf '%s\n' "$ids"
