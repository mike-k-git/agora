#!/bin/sh
# Tests for the password prompt of infra/superuser/superuser.sh on a real
# terminal (a pseudo-terminal driven by expect): a password sent the moment
# "Password: " appears must not show on the screen, while the email typed
# before it must (proof that the transcript records what the terminal echoes).
# No stack needed: the script stops at the login with "no answer".
# Needs expect. Run with `make test-superuser`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-superuser-tests.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

command -v expect >/dev/null 2>&1 || { echo "error: expect is not installed" >&2; exit 1; }

# Any readable file passes the certificate check; port 1 refuses the login.
: >"$work/cert"
email="pty-email-check@example.test"
secret="pty-secret-$$-not-real"

rc=0
# shellcheck disable=SC2016 # $env(...) is Tcl, read by expect
SUPERUSER_CACERT="$work/cert" EMAIL="$email" SECRET="$secret" \
  SCRIPT="$root/infra/superuser/superuser.sh" LOG="$work/transcript" \
  expect -c '
    # expect -c exits 0 after a Tcl error: catch it and exit non-zero
    if {[catch {
      set timeout 10
      log_user 0
      log_file -a -noappend $env(LOG)
      spawn sh $env(SCRIPT) https://127.0.0.1:1/api/core
      expect {
        "Email: " { send -- "$env(EMAIL)\r" }
        timeout { puts stderr "no Email prompt"; exit 2 }
        eof { puts stderr "the script ended before the Email prompt"; exit 2 }
      }
      expect {
        "Password: " { send -- "$env(SECRET)\r" }
        timeout { puts stderr "no Password prompt"; exit 2 }
        eof { puts stderr "the script ended before the Password prompt"; exit 2 }
      }
      expect {
        eof {}
        timeout { puts stderr "the script did not finish"; exit 2 }
      }
    } err]} { puts stderr $err; exit 3 }
  ' || rc=$?
[ "$rc" -eq 0 ] || { echo "error: expect run failed ($rc); transcript:" >&2; cat "$work/transcript" >&2; exit 1; }

# seen <text>: 0 when the transcript holds it, 1 when not; stops on a grep error
seen() {
  rc=0
  grep -qF -- "$1" "$work/transcript" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on the transcript" >&2; exit 1; }
  return "$rc"
}

if seen "$email"; then
  pass "the email typed at its prompt is echoed (the transcript records echo)"
else
  bad "the email typed at its prompt is echoed (the transcript records echo)"
fi
if seen "$secret"; then
  bad "a password sent right after the prompt is not shown"
else
  pass "a password sent right after the prompt is not shown"
fi
if seen "no answer"; then
  pass "the password was read and the script went on to the login"
else
  bad "the password was read and the script went on to the login"
fi

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed" >&2; exit 1; }
echo "All superuser prompt tests passed."
