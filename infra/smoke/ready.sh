#!/usr/bin/env bash
# Retries the probe of a readiness step until it passes, for at most
# <seconds> s (#245). The probe runs every 2 s. The script sends the output
# of the probe to /dev/null. At the deadline, the script names the service
# on stderr and exits 1. The script compares the time with the deadline
# after each probe. A step can therefore take the deadline plus one sleep
# and one probe.
# Usage: ready.sh <name> <seconds> <command> [argument...]
set -euo pipefail

usage() {
  echo "usage: $0 <name> <seconds> <command> [argument...]" >&2
  exit 2
}

[ $# -ge 3 ] || usage

name="$1"
seconds="$2"

deadline=$(($SECONDS + $seconds))

shift 2

while true
do
  if "$@" >/dev/null 2>&1; then exit 0; fi
  if [ $SECONDS -ge "$deadline" ]; then echo "$name did not answer within $seconds s" >&2; exit 1; fi
  sleep 2
done
