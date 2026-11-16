#!/bin/sh
# Tests of the log pipeline. See infra/elk/README.md, section "Tests".
#
#   1. Each line of cases.jsonl goes through the filter of logstash.conf in
#      a real Logstash and must come out with the level that the case names,
#      and without event.original, the raw copy that the input adds. No
#      line may come out dated more than 7 days ago or an hour ahead.
#   2. The result goes into a real Elasticsearch with the index template of
#      the repo. Elasticsearch must store every document. The query of the
#      "Error Logs" saved search must return the ERROR and FATAL cases, and
#      the query of "Malformed lines" the cases tagged "_malformed", and
#      nothing else. Security is on, as in the stack: the documents are
#      stored by a user with the role of Logstash and searched by a user
#      with the role of the Kibana admin (infra/elk/elasticsearch/roles),
#      and each of them, and a request without a login, is refused what
#      its role does not allow.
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

# A case with age_hours is dated that many hours ago (negative: ahead),
# as Filebeat dates a line; the others take the time Logstash reads them.
jq -c '{case: .name, container: {name: .container}, message: .message}
  + (if .age_hours then {"@timestamp": (now - .age_hours * 3600 | todate)} else {} end)' \
  "$cases" > "$work/events.jsonl"

echo "Running $total cases through the filter in $logstash_image..."
docker run --rm -i --name "$ls_name" -e XPACK_MONITORING_ENABLED=false \
  -v "$work/pipeline.conf:/tmp/pipeline.conf:ro" \
  "$logstash_image" logstash -f /tmp/pipeline.conf -w 1 --log.level=error \
  < "$work/events.jsonl" > "$work/logstash.out" 2> "$work/logstash.err" \
  || { tail -n 20 "$work/logstash.err" >&2; tail -n 20 "$work/logstash.out" >&2; fail "Logstash stopped with an error; is the filter valid?"; }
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
         then "\($e.name): must not have the tag \($e.not_tag)" else empty end),
      (if $e.rule_ids and $g["nginx.rule_ids"] != $e.rule_ids
         then "\($e.name): rule_ids is \($g["nginx.rule_ids"] | tojson), expected \($e.rule_ids | tojson)" else empty end),
      (if $e.path and $g["nginx.path"] != $e.path
         then "\($e.name): path is \($g["nginx.path"] | tojson), expected \($e.path | tojson)" else empty end)
    end
' > "$work/failures.txt"

if [ -s "$work/failures.txt" ]; then
  cat "$work/failures.txt" >&2
  fail "$(wc -l < "$work/failures.txt" | tr -d ' ') check(s) failed in the filter"
fi
echo "ok: the filter gives all $total cases the expected result"

# Retention (logstash.conf, first filter): nothing that comes out is more
# than 7 days old or more than an hour ahead.
jq -rn --slurpfile got "$work/got.jsonl" '
  $got[] | select(((.["@timestamp"] | sub("\\.[0-9]+"; "") | fromdate) - now) as $d
    | $d < -7 * 86400 or $d > 3600)
  | "\(.case): stored with @timestamp \(.["@timestamp"]), outside the 7 days kept"
' > "$work/failures.txt"
if [ -s "$work/failures.txt" ]; then
  cat "$work/failures.txt" >&2
  fail "the filter lets through lines the retention does not keep"
fi
echo "ok: every line that comes out is dated within the last 7 days"

[ "$filter_only" -eq 1 ] && exit 0

# ---- 2. Elasticsearch and the Error Logs search ------------------------

# Throwaway passwords for this container only, passed by name (-e NAME)
# so that they never appear on a command line
ELASTIC_PASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
WRITER_PASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
READER_PASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
for pw in "$ELASTIC_PASSWORD" "$WRITER_PASSWORD" "$READER_PASSWORD"; do
  [ ${#pw} -eq 32 ] || fail "could not generate the test passwords"
done
export ELASTIC_PASSWORD WRITER_PASSWORD READER_PASSWORD

# as <elastic|writer|reader|anonymous> <curl arguments>: one request as that user
as() {
  who=$1; shift
  case $who in
    elastic) var=ELASTIC_PASSWORD; user=elastic ;;
    writer) var=WRITER_PASSWORD; user=test_writer ;;
    reader) var=READER_PASSWORD; user=test_reader ;;
    anonymous) docker exec -i "$es_name" curl -s --connect-timeout 5 --max-time 30 "$@"; return ;;
  esac
  # The login goes in a curl config file in the container, so that the
  # standard input stays free for a request body (--data-binary @-).
  # shellcheck disable=SC2016 # expanded by the shell in the container
  docker exec -i -e "$var" "$es_name" sh -c 'u=$1 v=$2; shift 2; f=$(mktemp)
    printf "user = \"%s:%s\"\n" "$u" "$(printenv "$v")" > "$f"
    curl -s --connect-timeout 5 --max-time 30 -K "$f" "$@"; rc=$?; rm -f "$f"; exit $rc' sh "$user" "$var" "$@"
}
es() { as elastic "$@"; }

echo "Starting $es_image..."
docker run -d --name "$es_name" -e discovery.type=single-node \
  -e "ES_JAVA_OPTS=-Xms512m -Xmx512m" -e xpack.security.enabled=true \
  -e ELASTIC_PASSWORD "$es_image" >/dev/null
tries=0
until es -f -o /dev/null http://localhost:9200/_cluster/health 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -le 90 ] || { docker logs --tail 20 "$es_name" >&2; fail "Elasticsearch did not answer after 180 seconds"; }
  sleep 2
done

# The template makes every agora-logs-* index count its age from the date
# in its name, and refuses a name without one: the test index is dated.
test_index="agora-logs-$(jq -rn 'now | strftime("%Y.%m.%d")')"
es -f -o /dev/null -X PUT http://localhost:9200/_ilm/policy/agora-logs \
  -H 'Content-Type: application/json' --data-binary @- \
  < "$elk/elasticsearch/policies/ilm-agora-logs.json" \
  || fail "Elasticsearch rejected the lifecycle policy"
es -f -o /dev/null -X PUT http://localhost:9200/_index_template/agora-logs \
  -H 'Content-Type: application/json' --data-binary @- \
  < "$elk/elasticsearch/templates/agora-logs.json" \
  || fail "Elasticsearch rejected the index template"

for role in agora_logs_writer agora_logs_reader; do
  es -f -o /dev/null -X PUT "http://localhost:9200/_security/role/$role" \
    -H 'Content-Type: application/json' --data-binary @- \
    < "$elk/elasticsearch/roles/$role.json" \
    || fail "Elasticsearch rejected the role $role"
done
# The same roles as agora_logstash and agora_admin in setup.sh
jq -n '{password: env.WRITER_PASSWORD, roles: ["agora_logs_writer"]}' \
  | es -f -o /dev/null -X PUT http://localhost:9200/_security/user/test_writer \
    -H 'Content-Type: application/json' --data-binary @- \
  || fail "Elasticsearch rejected the user test_writer"
jq -n '{password: env.READER_PASSWORD, roles: ["kibana_admin", "agora_logs_reader"]}' \
  | es -f -o /dev/null -X PUT http://localhost:9200/_security/user/test_reader \
    -H 'Content-Type: application/json' --data-binary @- \
  || fail "Elasticsearch rejected the user test_reader"

# status <expected HTTP code> <what> <user> <curl arguments>
status() {
  want=$1 what=$2; shift 2
  got=$(as "$@" -o /dev/null -w '%{http_code}')
  [ "$got" = "$want" ] || fail "$what: expected HTTP $want, got $got"
  echo "ok: $what (HTTP $got)"
}
status 401 "a request without a login is refused" anonymous http://localhost:9200/agora-logs-*/_search
status 401 "a wrong password is refused" anonymous -u test_writer:wrong http://localhost:9200/_cluster/health

# "event" is left empty once the filter removed event.original.
jq -c 'del(.event) | {index: {}}, .' "$work/got.jsonl" > "$work/bulk.ndjson"
stored=$(jq -s 'length' "$work/got.jsonl")
as writer -X POST "http://localhost:9200/$test_index/_bulk?refresh=true" \
  -H 'Content-Type: application/x-ndjson' --data-binary @- \
  < "$work/bulk.ndjson" > "$work/bulk.out"
jq -e 'has("items")' "$work/bulk.out" >/dev/null 2>&1 \
  || { head -c 400 "$work/bulk.out" >&2; echo >&2; fail "Elasticsearch refused the bulk request"; }
rejected=$(jq -r '.items[].index | select(.error) | "\(.error.type): \(.error.reason)"' "$work/bulk.out")
if [ -n "$rejected" ]; then
  echo "$rejected" >&2
  fail "Elasticsearch rejected documents; each one is a lost log line"
fi
echo "ok: Elasticsearch stored all $stored documents, written by the role of Logstash"

# A line that arrives late goes to the index of its own day, which must
# leave 7 days after that day, not 7 days after it was created
# (templates/agora-logs.json, parse_origination_date).
old_day=$(jq -rn 'now - 6 * 86400 | strftime("%Y.%m.%d")')
old_ms=$(jq -rn 'now - 6 * 86400 | strftime("%Y-%m-%dT00:00:00Z") | fromdate * 1000')
as writer -f -o /dev/null -X POST "http://localhost:9200/agora-logs-$old_day/_doc?refresh=true" \
  -H 'Content-Type: application/json' -d '{"case":"late line"}' \
  || fail "the role of Logstash could not create the index agora-logs-$old_day"
got_ms=$(es -f "http://localhost:9200/agora-logs-$old_day/_ilm/explain" \
  | jq -r --arg i "agora-logs-$old_day" '.indices[$i].lifecycle_date_millis // empty')
[ -n "$got_ms" ] || fail "no lifecycle date for agora-logs-$old_day: is the policy applied?"
[ "$got_ms" = "$old_ms" ] \
  || fail "agora-logs-$old_day counts its age from $got_ms, not from its day ($old_ms)"
echo "ok: an index created today for a line of 6 days ago counts its age from that day"

# An index made by an earlier version has no date from its name: elasticsearch/
# reconcile.sh, run as setup.sh runs it (the curl image of the stack, in
# the same Compose network as Elasticsearch), must delete it if its day is
# more than 7 days ago, date it from its name otherwise, and leave any
# other name alone.
curl_image=$(image_of elasticsearch-setup)
es_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$es_name")
[ -n "$es_ip" ] || fail "no address for $es_name"
legacy() { # <index>: created the way the previous template did, no name date
  printf '{"settings":{"index.lifecycle.parse_origination_date":false}}' \
    | es -f -o /dev/null -X PUT "http://localhost:9200/$1" -H 'Content-Type: application/json' --data-binary @- \
    || fail "could not create the index $1"
  es -f -o /dev/null -X POST "http://localhost:9200/$1/_doc?refresh=true" \
    -H 'Content-Type: application/json' -d '{"case":"legacy"}' \
    || fail "could not add a document to the index $1"
}
over_day=$(jq -rn 'now - 30 * 86400 | strftime("%Y.%m.%d")')
recent_day=$(jq -rn 'now - 3 * 86400 | strftime("%Y.%m.%d")')
recent_ms=$(jq -rn 'now - 3 * 86400 | strftime("%Y-%m-%dT00:00:00Z") | fromdate * 1000')
legacy "agora-logs-$over_day"
legacy "agora-logs-$recent_day"
future_day=$(jq -rn 'now + 3 * 86400 | strftime("%Y.%m.%d")')
kept="agora-logs-backup agora-logs-$recent_day-restored agora-logs-$future_day agora-logs-2026.02.30"
for name in $kept; do legacy "$name"; done
before=$(es -f "http://localhost:9200/agora-logs-$recent_day/_ilm/explain" \
  | jq -r --arg i "agora-logs-$recent_day" '.indices[$i].lifecycle_date_millis // empty')
[ -n "$before" ] || fail "no lifecycle date for agora-logs-$recent_day"
[ "$before" != "$recent_ms" ] \
  || fail "the legacy index already counts from its name day: the test starts from the wrong state"
printf 'user = "elastic:%s"\n' "$ELASTIC_PASSWORD" > "$work/reconcile.auth"
# Twice: setup.sh runs it at every start, so it must run again on its own result.
for run in 1 2; do
  docker run --rm --user "$(id -u)" -v "$elk/elasticsearch:/setup:ro" -v "$work:/auth:ro" "$curl_image" \
    sh /setup/reconcile.sh "http://$es_ip:9200" /auth/reconcile.auth > "$work/reconcile.out" 2>&1 \
    || { cat "$work/reconcile.out" >&2; fail "reconcile.sh failed (run $run)"; }
done
over_code=$(as elastic -o /dev/null -w '%{http_code}' -I "http://localhost:9200/agora-logs-$over_day")
[ "$over_code" = "404" ] || fail "reconcile.sh left agora-logs-$over_day (30 days old), HTTP $over_code"
after=$(es -f "http://localhost:9200/agora-logs-$recent_day/_ilm/explain" \
  | jq -r --arg i "agora-logs-$recent_day" '.indices[$i].lifecycle_date_millis // empty')
[ "$after" = "$recent_ms" ] || fail "reconcile.sh left agora-logs-$recent_day counting from $after, not from its day ($recent_ms)"
for name in $kept; do
  left=$(es -f "http://localhost:9200/$name/_ilm/explain" \
    | jq -r --arg i "$name" '.indices[$i].lifecycle_date_millis // empty')
  created=$(es -f "http://localhost:9200/$name/_settings" \
    | jq -r --arg i "$name" '.[$i].settings.index.creation_date // empty')
  [ -n "$left" ] || fail "no lifecycle date for $name"
  [ "$left" = "$created" ] \
    || fail "reconcile.sh changed $name: it must be left as it is (lifecycle date ${left:-none}, created $created)"
done
echo "ok: an index from an earlier version is deleted at 30 days, dated from its name at 3 days; one dated in the future, one with no calendar day and two with other names are left"

status 403 "the role of Logstash cannot read the logs" writer "http://localhost:9200/$test_index/_search"
status 403 "the role of Logstash cannot delete an index" writer -X DELETE "http://localhost:9200/$test_index"
status 403 "the role of Logstash cannot write outside agora-logs-*" writer -X POST \
  -H 'Content-Type: application/json' -d '{"a":1}' http://localhost:9200/other/_doc
status 403 "the Kibana admin cannot write the logs" reader -X POST \
  -H 'Content-Type: application/json' -d '{"a":1}' "http://localhost:9200/$test_index/_doc"
status 403 "the Kibana admin cannot delete an index" reader -X DELETE "http://localhost:9200/$test_index"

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

  as reader -X POST "http://localhost:9200/$test_index/_search" \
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
check_search "WAF blocks" '.tag == "waf_denied"'
