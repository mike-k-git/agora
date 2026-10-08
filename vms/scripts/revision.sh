#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 describe <dir>" >&2
  exit 2
}

describe() {
  local hash changes dir

  dir="$1"
  hash=$(git -C "$dir" rev-parse --verify HEAD 2>/dev/null) || {
    echo "unknown"
    return 0
  }
  changes=$(git -C "$dir" status --porcelain -- . 2>/dev/null) || {
    echo "unknown"
    return 0
  }

  if [ -n "$changes" ]; then hash="${hash}-dirty"; fi
  echo "$hash"
}

[ $# -ge 2 ] || usage

dir="$2"
[ -z "$dir" ] && usage

case "$1" in
describe) describe "$dir" ;;
*) usage ;;
esac
