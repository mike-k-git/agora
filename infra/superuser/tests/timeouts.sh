#!/bin/sh
# Tests for the time limits of infra/superuser/superuser.sh against a fake Core
# that never answers one route: a silent sign-in, list or sign-out ends the
# session within its limit instead of hanging, and a review whose answer never
# came is not sent again. A run against the fake Core that answers everything
# is the control: it must sign out normally.
# No stack needed; needs python3, curl and jq. Run with `make test-superuser`.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/agora-superuser-tests.XXXXXX")
server=""
cleanup() {
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

for tool in python3 curl jq; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is not installed" >&2; exit 1; }
done

# Fake Core: answers like Core, except that the route named in $work/silent
# (method and path, e.g. "POST /auth/logout") gets no answer at all. Every
# request is logged to $work/requests.
cat >"$work/fake.py" <<'EOF'
import json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

work = sys.argv[1]
answers = {
    "POST /api/core/auth/login": (200, {"accessToken": "a", "refreshToken": "r"}),
    "GET /api/core/auth/me": (200, {"id": "11111111-1111-4111-8111-111111111111"}),
    "GET /api/core/organization-requests": (200, [{"id": "r1", "organizationName": "Fake Org"}]),
    "PATCH /api/core/organization-requests/r1": (200, {"organizationName": "Fake Org", "status": "APPROVED"}),
    "POST /api/core/auth/logout": (204, None),
}

class Handler(BaseHTTPRequestHandler):
    def handle_one(self):
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        route = f"{self.command} {self.path}"
        with open(f"{work}/requests", "a") as log:
            log.write(route + "\n")
        with open(f"{work}/silent") as f:
            if f.read().strip() == route.replace("/api/core", "", 1):
                threading.Event().wait()
        code, body = answers.get(route, (404, {"detail": "not found"}))
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PATCH = handle_one

    def log_message(self, *args):
        pass

ThreadingHTTPServer.daemon_threads = True
httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
with open(f"{work}/port", "w") as f:
    f.write(str(httpd.server_address[1]))
httpd.serve_forever()
EOF

# start_server / stop_server: one fake Core per session, on a free port
start_server() {
  rm -f "$work/port"
  python3 "$work/fake.py" "$work" &
  server=$!
  tries=0
  until [ -s "$work/port" ]; do
    tries=$((tries + 1))
    [ "$tries" -le 50 ] || { echo "error: the fake Core did not start" >&2; exit 1; }
    sleep 0.1
  done
  url="http://127.0.0.1:$(cat "$work/port")/api/core"
}
stop_server() {
  kill "$server" 2>/dev/null || true
  wait "$server" 2>/dev/null || true
  server=""
}
: >"$work/cert"

# session <silent route> <stdin> <seconds allowed>: runs superuser.sh with a
# 2 s limit, output in $work/out; returns 1 when it outlives the seconds
# allowed. A shell waiting on a hung curl ignores signals until curl returns,
# so a session that runs too long is ended by stopping the fake Core: its
# connections close, curl returns, and the script exits.
session() {
  printf '%s\n' "$1" >"$work/silent"
  : >"$work/requests"
  printf '%b' "$2" >"$work/in"
  start_server
  SUPERUSER_CACERT="$work/cert" SUPERUSER_MAX_TIME=2 \
    sh "$root/infra/superuser/superuser.sh" "$url" <"$work/in" >"$work/out" 2>&1 &
  pid=$!
  waited=0
  late=no
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$3" ]; then
      late=yes
      stop_server
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid" 2>/dev/null || true
  stop_server
  [ "$late" = no ]
}

# seen <text>: 0 when the output holds it, 1 when not; stops on a grep error
seen() {
  rc=0
  grep -qF -- "$1" "$work/out" || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on the output" >&2; exit 1; }
  return "$rc"
}

# count <route>: how many times the fake Core received it
count() {
  rc=0
  n=$(grep -cxF -- "$1" "$work/requests") || rc=$?
  [ "$rc" -le 1 ] || { echo "error: grep failed ($rc) on the request log" >&2; exit 1; }
  printf '%s' "$n"
}

login='admin@example.test\npassword-not-real\n'

check() { # check <name> <condition result>
  if [ "$2" = yes ]; then pass "$1"; else bad "$1"; cat "$work/out"; fi
}

if session "" "${login}q\n" 10 && seen "Signed out."; then r=yes; else r=no; fi
check "control: with every route answered, the session signs in and out" "$r"

if session "POST /auth/login" "$login" 10 && seen "sign-in: no answer"; then r=yes; else r=no; fi
check "a silent sign-in ends the session with 'no answer' within the limit" "$r"

if session "GET /organization-requests" "$login" 10 && seen "list: no answer" && seen "Signed out."; then r=yes; else r=no; fi
check "a silent list ends the session within the limit and still signs out" "$r"

if session "POST /auth/logout" "${login}q\n" 10 && seen "sign-out failed"; then r=yes; else r=no; fi
check "a silent sign-out on quit warns and ends within the limit" "$r"

if session "PATCH /organization-requests/r1" "${login}a1\ny\n" 10 && seen "may or may not have been made"; then r=yes; else r=no; fi
check "a review with no answer says its outcome is unknown" "$r"
if [ "$(count "PATCH /api/core/organization-requests/r1")" = 1 ]; then r=yes; else r=no; fi
check "a review with no answer is sent once, never again" "$r"

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed" >&2; exit 1; }
echo "All superuser time-limit tests passed."
