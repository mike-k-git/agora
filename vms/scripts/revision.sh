#!/usr/bin/env bash
set -euo pipefail

FLOOR="e39bbfc07270d98a1747ad323cedbb311ab4cb67"

usage() {
  printf 'usage: %s <command> [<args>]\n\tdescribe <dir>\n\tcheck\n' "$0" >&2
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

fail() {
  echo "$1" >&2
  exit 1
}

check() {
  local ids name rev entry repo failed src id

  failed=""

  ids=$(docker ps --filter "label=com.docker.compose.service=vms" --format '{{.ID}}') || fail "docker ps failed"

  if [ -z "$ids" ]; then fail "no running vms containers"; fi

  for id in $ids; do
    name=$(docker inspect "$id" --format '{{.Name}}') || fail "docker inspect failed"
    rev=$(docker inspect "$name" --format '{{index .Config.Labels "org.opencontainers.image.revision" }}') || fail "docker inspect failed"
    entry=$(docker inspect "$name" --format '{{index .Config.Labels "com.docker.image.source.entrypoint" }}') || fail "docker inspect failed"
    repo=$(pwd)

    if [ -n "$entry" ]; then
      echo "$name: Buildx replaced the label" >&2
      failed=1
      continue
    fi

    if [ "$rev" = dev ]; then
      src=$(docker inspect "$name" --format '{{range .Mounts}}{{if eq .Destination "/app"}}{{.Source}}{{end}}{{end}}') || fail "docker inspect failed"
      if [ -z "$src" ]; then
        echo "$name: no /app mount" >&2
        failed=1
        continue
      fi
      rev=$(describe "$src")
      repo="$src"
    fi

    echo "${name} ${rev}"

    if [[ ! $rev =~ ^[0-9a-f]{40}$ ]]; then
      echo "$name: not a clean commit" >&2
      failed=1
      continue
    fi

    if ! git -C "$repo" merge-base --is-ancestor "$FLOOR" "$rev"; then
      echo "$name: does not contain ${FLOOR}" >&2
      failed=1
    fi
  done

  if [ -n "$failed" ]; then exit 1; fi
}

case "${1:-}" in
describe)
  [ $# -ge 2 ] || usage
  dir="$2"
  [ -z "$dir" ] && usage
  describe "$dir"
  ;;
check)
  check
  ;;
*) usage ;;
esac
