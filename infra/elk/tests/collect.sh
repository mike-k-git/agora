#!/bin/sh
# Test of what Filebeat collects. See infra/elk/README.md, section "Tests".
#
# A real Filebeat runs with the filebeat.yml of the repo, next to five
# containers that each print one line:
#
#   project-own       started by Compose in the project         collected
#   byhand            started by hand with the project label    collected
#   project-logstash  in the project, but left out by name      not collected
#   other-own         started by Compose in a project whose
#                     name starts with the name of ours         not collected
#   manual            no Compose label, named like one of ours  not collected
#
# Compose starts its containers itself (collect.compose.yml): Filebeat
# reads the label of a container that Compose made in another place than
# the label of a container that carries it alone, so a container made by
# hand does not stand for one of a real stack.
#
# The test needs no running stack and does not touch one.
#
# Usage: collect.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
elk=$(cd "$here/.." && pwd)
root=$(cd "$elk/../.." && pwd)

fail() { echo "error: $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail "docker is required for the log tests"
docker compose version >/dev/null 2>&1 || fail "docker compose is required for the log tests"
[ -s "$elk/filebeat.yml" ] || fail "$elk/filebeat.yml is missing or empty"
[ -s "$here/collect.compose.yml" ] || fail "$here/collect.compose.yml is missing or empty"

# The image that the Compose file gives Filebeat, so that the test uses
# the version that the stack runs.
image=$(awk '$0 == "  filebeat:" { f = 1; next } f && /^  [a-z]/ { f = 0 } f && $1 == "image:" { print $2; exit }' "$root/docker-compose.base.yml")
[ -n "$image" ] || fail "no image for the service filebeat in docker-compose.base.yml"

# Not the project of a real stack: its Filebeat does not collect these.
project="elk-collect-test"
other="$project-other"
fb_name="elk-test-collect-shipper"
byhand="$project-byhand-1"
manual="$project-manual-1"

# compose <project> <role> <compose arguments>
compose() {
  compose_project=$1
  compose_role=$2
  shift 2
  COLLECT_IMAGE="$image" COLLECT_ROLE="$compose_role" \
    docker compose -p "$compose_project" -f "$here/collect.compose.yml" "$@"
}

cleanup() {
  docker rm -f "$fb_name" "$byhand" "$manual" >/dev/null 2>&1 || true
  compose "$project" project down --remove-orphans >/dev/null 2>&1 || true
  compose "$other" other down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM
cleanup

# start_printer <name> <line to print> [docker run options]
start_printer() {
  printer_name=$1
  printer_line=$2
  shift 2
  docker run -d --name "$printer_name" --log-driver json-file "$@" --entrypoint sh "$image" \
    -c "echo $printer_line; sleep 600" >/dev/null \
    || fail "could not start the container $printer_name"
}

echo "Starting five containers and $image..."
compose "$other" other up -d own >/dev/null 2>&1 \
  || fail "could not start the Compose project $other"
start_printer "$manual" collect-test-manual
compose "$project" project up -d >/dev/null 2>&1 \
  || fail "could not start the Compose project $project"
start_printer "$byhand" collect-test-byhand --label "com.docker.compose.project=$project"

# The events go to the standard output of the Filebeat container instead
# of Logstash; everything else is the configuration of the stack.
docker run -d --name "$fb_name" --user root \
  -e "COMPOSE_PROJECT_NAME=$project" \
  -v "$elk/filebeat.yml:/usr/share/filebeat/filebeat.yml:ro" \
  -v /var/lib/docker/containers:/var/lib/docker/containers:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  "$image" --strict.perms=false \
  -E output.logstash.enabled=false -E output.console.enabled=true >/dev/null \
  || fail "could not start Filebeat"

collected() { docker logs "$fb_name" 2>/dev/null | grep -c "\"message\":\"$1\"" || true; }

wanted="collect-test-project-own collect-test-byhand"
unwanted="collect-test-project-logstash collect-test-other-own collect-test-manual"

all_wanted() {
  for line in $wanted; do
    [ "$(collected "$line")" -ge 1 ] || return 1
  done
}

tries=0
until all_wanted; do
  tries=$((tries + 1))
  if [ "$(docker inspect -f '{{.State.Running}}' "$fb_name" 2>/dev/null)" != "true" ]; then
    docker logs --tail 20 "$fb_name" >&2 || true
    fail "Filebeat stopped; is filebeat.yml valid?"
  fi
  if [ "$tries" -gt 30 ]; then
    docker logs --tail 20 "$fb_name" >&2 || true
    for line in $wanted; do
      [ "$(collected "$line")" -ge 1 ] || echo "Filebeat did not collect \"$line\"" >&2
    done
    fail "Filebeat did not collect every container of its own project after 60 seconds"
  fi
  sleep 2
done

# The other containers started before the last collected one. Give
# Filebeat time to ship a line that it should not have picked up.
sleep 10

failed=0
for line in $unwanted; do
  if [ "$(collected "$line")" -ne 0 ]; then
    echo "Filebeat collected \"$line\", which it must leave out" >&2
    failed=1
  fi
done
[ "$failed" -eq 0 ] || fail "Filebeat collects containers outside its Compose project, or Logstash or Filebeat"
echo "ok: Filebeat collects the two containers of its project, and none of the three others"
