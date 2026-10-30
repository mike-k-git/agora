#!/bin/sh
# Tests for the prod operator password prompt of infra/vault/operator.sh on a
# real terminal (a pseudo-terminal driven by expect). No Vault needed: a
# stand-in `docker` answers "unsealed" and refuses the login.
#
#   1. a password sent the moment the prompt appears is not shown
#   2. control: a copy of the script that never turns echo off shows it, so
#      the transcript does record what the terminal echoes
#   3. Ctrl-C at the prompt exits 130 and leaves the terminal echoing
#
# Needs expect, jq and openssl. Run with `make test-vault`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-vault-prompt.XXXXXX")
trap 'rm -rf "$work"' EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

for tool in expect jq openssl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is not installed" >&2; exit 1; }
done

mkdir -p "$work/shim"
cat >"$work/shim/docker" <<'EOF'
#!/bin/sh
case " $* " in
  *" vault status "*) exit 0 ;;
  *" auth/userpass/login/operator "*) cat >/dev/null; echo "refused by the stand-in" >&2; exit 2 ;;
  *) echo "stand-in docker: unexpected call: $*" >&2; exit 1 ;;
esac
EOF
chmod +x "$work/shim/docker"

# The control copy: identical except that echo is never turned off
sed 's/stty -echo ||/: ||/' "$root/infra/vault/operator.sh" >"$work/no-echo-off.sh"
if cmp -s "$root/infra/vault/operator.sh" "$work/no-echo-off.sh"; then
  echo "error: the control copy is identical to operator.sh; the sed pattern no longer matches" >&2
  exit 1
fi

secret="pty-operator-secret-$$"

# run <script> <transcript> <action>: spawn the script on a pty, then print
# its exit code and the terminal's echo flag with markers the spawn line
# itself cannot contain; the outer shell survives Ctrl-C (`trap :`, not
# ignored, so the script still receives it). Action "type" sends the secret
# at the prompt, "interrupt" sends Ctrl-C.
run() {
  rc=0
  # shellcheck disable=SC2016 # $env(...) is Tcl, read by expect
  PATH="$work/shim:$PATH" VAULT_CONTAINER=stand-in SCRIPT="$1" LOG="$2" ACTION="$3" SECRET="$secret" \
    expect -c '
      # expect -c exits 0 after a Tcl error: catch it and exit non-zero
      if {[catch {
        set timeout 10
        log_user 0
        log_file -a -noappend $env(LOG)
        spawn sh -c {trap : INT; sh "$SCRIPT" prod; echo "exit=$?"; stty -a | tr " ;" "\n\n" | grep -x -e echo -e -echo | sed "s/^/ECHOFLAG=/"}
        expect {
          "Vault operator password: " {
            if {$env(ACTION) eq "type"} { send -- "$env(SECRET)\r" } else { send "\003" }
          }
          timeout { puts stderr "no password prompt"; exit 2 }
          eof { puts stderr "the script ended before the prompt"; exit 2 }
        }
        expect {
          eof {}
          timeout { puts stderr "the script did not finish"; exit 2 }
        }
      } err]} { puts stderr $err; exit 3 }
    ' || rc=$?
  [ "$rc" -eq 0 ] || { echo "error: expect run failed ($rc); transcript:" >&2; cat "$2" >&2; exit 1; }
}

# seen <file> <text>: 0 when the file holds it, 1 when not; stops on a grep error
seen() {
  rc=0
  grep -qF -- "$2" "$1" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on $1" >&2; exit 1; }
  return "$rc"
}

run "$root/infra/vault/operator.sh" "$work/typed" type
if seen "$work/typed" "$secret"; then
  bad "a password sent right after the prompt is not shown"
else
  pass "a password sent right after the prompt is not shown"
fi
if seen "$work/typed" "operator login was refused"; then
  pass "the password was read and the script went on to the login"
else
  bad "the script did not reach the login: $(cat "$work/typed")"
fi

run "$work/no-echo-off.sh" "$work/control" type
if seen "$work/control" "$secret"; then
  pass "control: without stty -echo the same password is shown"
else
  bad "control: the password is not shown even without stty -echo: the transcript proves nothing"
fi

run "$root/infra/vault/operator.sh" "$work/ctrl-c" interrupt
if seen "$work/ctrl-c" "exit=130"; then
  pass "Ctrl-C at the prompt exits 130"
else
  bad "Ctrl-C at the prompt did not exit 130: $(cat "$work/ctrl-c")"
fi
if seen "$work/ctrl-c" "ECHOFLAG=-echo"; then
  bad "the terminal is left with echo off after Ctrl-C"
elif seen "$work/ctrl-c" "ECHOFLAG=echo"; then
  pass "the terminal echoes again after Ctrl-C"
else
  bad "no echo flag was printed: $(cat "$work/ctrl-c")"
fi

[ "$fails" -eq 0 ] || { echo "RESULT: $fails failed" >&2; exit 1; }
echo "RESULT: all passed"
