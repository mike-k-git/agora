#!/bin/sh
# Check on a running stack that the logs reach Elasticsearch. Step 8 of
# `make test-smoke`. See infra/elk/README.md, section "Tests".
#
# Two things must hold:
#
#   1. Every running container of the Compose project that has printed a
#      line since it started has at least one document that is not older
#      than its start. Logstash and Filebeat are left out, as filebeat.yml
#      leaves them out.
#   2. At least one document is not older than the window. Old documents
#      do not count: they would hide a Filebeat that has stopped
#      collecting.
#
# It says whether lines arrive, not whether they are parsed well; the
# cases of run.sh are for that.
#
# Usage: shipped.sh
#   COMPOSE_PROJECT_NAME  project to check              (default: agora)
#   ELASTICSEARCH_URL     where Elasticsearch answers   (default: http://localhost:9200)
#   ENV_FILE              holds the dev elastic login   (default: .env.dev)
#   SMOKE_LOG_WINDOW      a time like 5m or 30s         (default: 5m)
#   SMOKE_LOG_WAIT        seconds to wait for a line
#                         that is on its way            (default: 30)
set -eu

err=$(mktemp)
trap 'rm -f "$err"' EXIT

project=${COMPOSE_PROJECT_NAME:-agora}
es=${ELASTICSEARCH_URL:-http://localhost:9200}
window=${SMOKE_LOG_WINDOW:-5m}
wait_max=${SMOKE_LOG_WAIT:-30}

fail() { echo "error: $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail "docker is required"
command -v curl >/dev/null 2>&1 || fail "curl is required"

# count <query as JSON>: the number of documents in agora-logs-* that match
count() {
  count_reply=$(sh "$(dirname "$0")/../curl-dev.sh" -sf -H 'Content-Type: application/json' -d "{\"query\":$1}" "$es/agora-logs-*/_count") \
    || { echo "Elasticsearch at $es did not answer the query; is the stack up, and is SMOKE_LOG_WINDOW ($window) a time like 5m or 30s?" > "$err"; return 1; }
  count_value=$(printf '%s' "$count_reply" | sed -n 's/.*"count":\([0-9][0-9]*\).*/\1/p')
  [ -n "$count_value" ] || { echo "no count in the answer of Elasticsearch: $count_reply" > "$err"; return 1; }
  echo "$count_value"
}

names=$(docker ps --filter "label=com.docker.compose.project=$project" --format '{{.Names}}' | sort) \
  || fail "could not list the containers; is Docker running?"
[ -n "$names" ] || fail "no running container of the Compose project $project"

# The containers that must have documents, each with the time it started.
expected=""
for name in $names; do
  case "$name" in *logstash* | *filebeat*) continue ;; esac
  started=$(docker inspect -f '{{.State.StartedAt}}' "$name" | cut -c1-19)
  [ -n "$started" ] || fail "could not read when $name started"
  # a container that has printed nothing has nothing to ship
  if docker logs --since "${started}Z" "$name" 2>&1 | grep -q '[^[:space:]]'; then
    expected="$expected $name=${started}Z"
  fi
done
[ -n "$expected" ] || fail "no container of the project $project has printed a line yet"

# missing: the expected containers that have no document yet
missing() {
  for entry in $expected; do
    entry_name=${entry%%=*}
    entry_started=${entry#*=}
    entry_count=$(count "{\"bool\":{\"filter\":[{\"term\":{\"container.name.keyword\":\"$entry_name\"}},{\"range\":{\"@timestamp\":{\"gte\":\"$entry_started\"}}}]}}") || return 1;
    [ "$entry_count" -gt 0 ] || printf ' %s' "$entry_name"
  done
}

# A line that was printed a moment ago can still be on its way.
deadline=$(($(date +%s) + $wait_max))
if absent=$(missing); then failed=0; else failed=1; fi
while ( [ "$failed" = 1 ] || [ -n "$absent" ]; ) && [ "$(date +%s)" -lt "$deadline" ]; do
  sleep 3
  if absent=$(missing); then failed=0; else failed=1; fi
done

if [ "$failed" = 1 ]; then fail "$(cat "$err")"; fi

if [ -n "$absent" ]; then
  for name in $absent; do
    echo "no document from $name since it started" >&2
  done
  fail "Filebeat does not ship every container of the project; see 'docker logs ${project}-filebeat-1'"
fi

recent=$(count "{\"range\":{\"@timestamp\":{\"gte\":\"now-$window\"}}}")
[ "$recent" -gt 0 ] || fail "agora-logs-* received no document in the last $window; see 'docker logs ${project}-filebeat-1'"

total=0
for entry in $expected; do total=$((total + 1)); done
echo "$total containers have documents since they started; $recent documents in the last $window"
