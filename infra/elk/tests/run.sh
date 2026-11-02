#!/bin/sh
# Tests of the log pipeline. See infra/elk/README.md, section "Tests".
#
#   1. Each line of cases.jsonl goes through the filter of logstash.conf in
#      a real Logstash and must come out with the level that the case names,
#      and without event.original, the raw copy that the input adds.
#   2. The result goes into a real Elasticsearch with the index template of
#      the repo. Elasticsearch must store every document. The query of the
#      "Error Logs" saved search must return the ERROR and FATAL cases, and
#      the query of "Malformed lines" the cases tagged "_malformed", and
#      nothing else.
#
# One worker (-w 1) keeps the events in the order of the cases, so that
# a case can depend on the type that an earlier case gave a field.
#
# Usage: run.sh [--filter-only]
set -eu

here=$(cd "$(dirname "$0")" && pwd)
elk=$(cd "$here/.." && pwd)
root=$(cd "$elk/../.." && pwd)
cases="$here/cases.jsonl"
filter_only=0
[ "${1:-}" = "--filter-only" ] && filter_only=1

fail() { echo "error: $*" >&2; exit 1; }

for tool in docker jq; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is required for the log tests"
done

# The image that the Compose file gives a service, so that the tests use
# the versions that the stack runs.
image_of() {
  found=$(awk -v s="  $1:" '$0 == s { f = 1; next } f && /^  [a-z]/ { f = 0 } f && $1 == "image:" { print $2; exit }' "$root/docker-compose.base.yml")
  [ -n "$found" ] || fail "no image for the service $1 in docker-compose.base.yml"
  echo "$found"
}
logstash_image=$(image_of logstash)
es_image=$(image_of elasticsearch)

# Not "agora-...": the Filebeat of a running stack does not collect them.
ls_name="elk-test-logstash"
es_name="elk-test-elasticsearch"
work=$(mktemp -d)
cleanup() {
  docker rm -f "$ls_name" "$es_name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
docker rm -f "$ls_name" "$es_name" >/dev/null 2>&1 || true

[ -s "$cases" ] || fail "$cases is missing or empty"
total=$(jq -s 'length' "$cases") || fail "$cases is not valid JSON lines"

# ---- 1. the filter -----------------------------------------------------

{
  echo 'input { stdin { codec => json_lines } }'
  awk '/^filter \{/ { f = 1 } /^output \{/ { f = 0 } f' "$elk/logstash.conf"
  echo 'output { stdout { codec => json_lines } }'
} > "$work/pipeline.conf"
grep -q '^filter {' "$work/pipeline.conf" || fail "no filter block found in $elk/logstash.conf"

jq -c '{case: .name, container: {name: .container}, message: .message}' "$cases" > "$work/events.jsonl"

echo "Running $total cases through the filter in $logstash_image..."
docker run --rm -i --name "$ls_name" -e XPACK_MONITORING_ENABLED=false \
  -v "$work/pipeline.conf:/tmp/pipeline.conf:ro" \
  "$logstash_image" logstash -f /tmp/pipeline.conf -w 1 --log.level=error \
  < "$work/events.jsonl" > "$work/logstash.out" 2> "$work/logstash.err" \
  || { tail -n 20 "$work/logstash.err" >&2; fail "Logstash stopped with an error; is the filter valid?"; }
grep '^{' "$work/logstash.out" > "$work/got.jsonl" || true
[ -s "$work/got.jsonl" ] || { tail -n 20 "$work/logstash.err" >&2; fail "Logstash returned no event"; }

jq -rn --slurpfile exp "$cases" --slurpfile got "$work/got.jsonl" '
  ($got | map({key: .case, value: .}) | from_entries) as $by
  | $exp[]
  | . as $e
  | $by[$e.name] as $g
  | if $e.dropped then
      (if $g then "\($e.name): must be dropped, but was stored as \($g["log.level"])" else empty end)
    elif $g == null then
      "\($e.name): no event came out"
    else
      (if $g["log.level"] != $e.level
         then "\($e.name): level is \($g["log.level"]), expected \($e.level)" else empty end),
      (if (($g["log.message"] // "") | length) == 0
         then "\($e.name): no log.message" else empty end),
      (if $g.event.original
         then "\($e.name): the raw line is still in event.original" else empty end),
      (if $e.log_message and $g["log.message"] != $e.log_message
         then "\($e.name): message is \($g["log.message"] | tojson), expected \($e.log_message | tojson)" else empty end),
      (if $e.tag and ((($g.tags // []) | index($e.tag)) == null)
         then "\($e.name): tag \($e.tag) is missing, tags are \($g.tags // [] | tojson)" else empty end),
      (if $e.not_tag and ((($g.tags // []) | index($e.not_tag)) != null)
         then "\($e.name): must not have the tag \($e.not_tag)" else empty end)
    end
' > "$work/failures.txt"

if [ -s "$work/failures.txt" ]; then
  cat "$work/failures.txt" >&2
  fail "$(wc -l < "$work/failures.txt" | tr -d ' ') check(s) failed in the filter"
fi
echo "ok: the filter gives all $total cases the expected result"

[ "$filter_only" -eq 1 ] && exit 0

# ---- 2. Elasticsearch and the Error Logs search ------------------------

es() { docker exec -i "$es_name" curl -s "$@"; }

echo "Starting $es_image..."
docker run -d --name "$es_name" -e discovery.type=single-node \
  -e "ES_JAVA_OPTS=-Xms512m -Xmx512m" -e xpack.security.enabled=false \
  "$es_image" >/dev/null
tries=0
until es -f -o /dev/null http://localhost:9200/_cluster/health 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -le 90 ] || { docker logs --tail 20 "$es_name" >&2; fail "Elasticsearch did not answer after 180 seconds"; }
  sleep 2
done

es -f -o /dev/null -X PUT http://localhost:9200/_index_template/agora-logs \
  -H 'Content-Type: application/json' --data-binary @- \
  < "$elk/elasticsearch/templates/agora-logs.json" \
  || fail "Elasticsearch rejected the index template"

# "event" is left empty once the filter removed event.original.
jq -c 'del(.event) | {index: {}}, .' "$work/got.jsonl" > "$work/bulk.ndjson"
stored=$(jq -s 'length' "$work/got.jsonl")
es -X POST 'http://localhost:9200/agora-logs-test/_bulk?refresh=true' \
  -H 'Content-Type: application/x-ndjson' --data-binary @- \
  < "$work/bulk.ndjson" > "$work/bulk.out"
jq -e 'has("items")' "$work/bulk.out" >/dev/null 2>&1 \
  || { head -c 400 "$work/bulk.out" >&2; echo >&2; fail "Elasticsearch refused the bulk request"; }
rejected=$(jq -r '.items[].index | select(.error) | "\(.error.type): \(.error.reason)"' "$work/bulk.out")
if [ -n "$rejected" ]; then
  echo "$rejected" >&2
  fail "Elasticsearch rejected documents; each one is a lost log line"
fi
echo "ok: Elasticsearch stored all $stored documents"

# check_search <title of the saved search> <jq filter that selects the cases it must return>
check_search() {
  search=$(jq -c --arg title "$1" 'select(.type == "search" and .attributes.title == $title)
    | .attributes.kibanaSavedObjectMeta.searchSourceJSON | fromjson' "$elk/kibana/saved-objects.ndjson")
  [ -n "$search" ] || fail "no saved search \"$1\" in $elk/kibana/saved-objects.ndjson"
  echo "$search" | jq '{
      size: 1000,
      _source: ["case"],
      query: {bool: {
        must: [{query_string: {query: .query.query}}],
        filter: ([.filter[]?.meta.params[]?.query] | if length > 0
          then [{bool: {should: ., minimum_should_match: 1}}] else [] end)
      }}
    }' > "$work/query.json"

  es -X POST http://localhost:9200/agora-logs-test/_search \
    -H 'Content-Type: application/json' --data-binary @- \
    < "$work/query.json" > "$work/search.out"
  jq -e 'has("hits")' "$work/search.out" >/dev/null 2>&1 \
    || { head -c 400 "$work/search.out" >&2; echo >&2; fail "Elasticsearch refused the query of \"$1\""; }

  jq -r '.hits.hits[]._source.case' "$work/search.out" | sort > "$work/found.txt"
  jq -r "select((.dropped | not) and ($2)) | .name" "$cases" | sort > "$work/wanted.txt"
  [ -s "$work/wanted.txt" ] || fail "no case for the search \"$1\"; add one to $cases"
  if ! cmp -s "$work/wanted.txt" "$work/found.txt"; then
    echo "\"$1\" must return exactly the cases where $2:" >&2
    comm -23 "$work/wanted.txt" "$work/found.txt" | sed 's/^/  missing: /' >&2
    comm -13 "$work/wanted.txt" "$work/found.txt" | sed 's/^/  not expected: /' >&2
    fail "the search \"$1\" does not match the cases"
  fi
  echo "ok: \"$1\" returns its $(wc -l < "$work/wanted.txt" | tr -d ' ') cases, and only them"
}

check_search "Error Logs" '.level == "ERROR" or .level == "FATAL"'
check_search "Malformed lines" '.tag == "_malformed"'
