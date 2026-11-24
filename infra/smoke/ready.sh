#!/usr/bin/env bash
# Retries the probe of a readiness step until it passes, for at most
# <seconds> s (#245). The script waits 2 s between two probes and reads the
# clock every 0.2 s during that wait. The script sends the output of the
# probe to /dev/null. The probe runs in the background, in a separate
# process group. The script reads the clock every 0.2 s while the probe
# runs. At the deadline, the script sends TERM to the group, names the
# service and exits 1. The script does not start a probe at the deadline
# or later. The script reads the clock before it accepts the status of a
# probe. A status 0 that the script reads at the deadline or later does
# not pass the step.
# Usage: ready.sh <name> <seconds> <command> [argument...]
set -euo pipefail

usage() {
  echo "usage: $0 <name> <seconds> <command> [argument...]" >&2
  exit 2
}

[ $# -ge 3 ] || usage

name="$1"
seconds="$2"
deadline=$((SECONDS + seconds))

shift 2

pid=""
trap '{ [ -n "$pid" ] && kill -- -"$pid" || true; } 2>/dev/null' EXIT

report() {
  echo "$name did not answer within $seconds s" >&2
  exit 1
}

while true; do
  if [ $SECONDS -ge "$deadline" ]; then report; fi
  set -m
  "$@" >/dev/null 2>&1 </dev/null &
  pid=$!
  set +m
  while kill -0 "$pid" 2>/dev/null; do
    if [ $SECONDS -ge "$deadline" ]; then report; fi
    sleep 0.2
  done
  if wait "$pid"; then
    status=0
  else
    status=$?
  fi
  pid=""
  if [ $SECONDS -ge "$deadline" ]; then report; fi
  if [ "$status" = 0 ]; then exit 0; fi
  i=0
  while [ "$i" -lt 10 ]; do
    if [ $SECONDS -ge "$deadline" ]; then report; fi
    i=$((i + 1))
    sleep 0.2
  done
done
