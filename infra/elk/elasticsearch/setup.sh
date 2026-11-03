#!/bin/sh
# Runs at every start of the stack, after Elasticsearch is healthy: the
# users and roles, the retention and archive policies, the index template,
# then the Kibana saved objects. Every step can run again on its own result.
#
# Environment (from this container's Vault agent, infra/vault/agents/
# elasticsearch-setup.ctmpl): ELASTIC_PASSWORD, KIBANA_SYSTEM_PASSWORD,
# LOGSTASH_ES_PASSWORD, KIBANA_ADMIN_PASSWORD. Values go to curl through
# files and standard input, never on a command line.
set -eu

for name in ELASTIC_PASSWORD KIBANA_SYSTEM_PASSWORD LOGSTASH_ES_PASSWORD KIBANA_ADMIN_PASSWORD; do
  eval "value=\${$name:-}"
  [ -n "$value" ] || { echo "error: $name is empty: this container's Vault agent did not render it" >&2; exit 1; }
done

# The other passwords are generated as hex; this one is typed (operator.sh
# refuses the same characters before storing it).
case $KIBANA_ADMIN_PASSWORD in
  *[[:cntrl:]]*) echo "error: KIBANA_ADMIN_PASSWORD in Vault holds a tab or another control character, which this script cannot send; nothing was changed. Give it a new value: make vault-rotate-prod NAME=KIBANA_ADMIN_PASSWORD" >&2; exit 1 ;;
esac

# The elastic login, as a curl config file that only this user can read
umask 077
auth=$(mktemp)
trap 'rm -f "$auth"' EXIT
printf 'user = "elastic:%s"\n' "$ELASTIC_PASSWORD" > "$auth"

es() { curl -sf --connect-timeout 5 --max-time 30 -K "$auth" "$@"; }

echo "Waiting for Elasticsearch..."
tries=0
until es --max-time 10 -o /dev/null http://elasticsearch:9200/_cluster/health; do
  tries=$((tries + 1))
  # 401 for ever means the stored elastic password is not the one in Vault
  [ "$tries" -lt 90 ] || { echo "error: Elasticsearch did not accept the elastic login within 3 minutes (a volume made with another password? infra/elk/README.md, Access)" >&2; exit 1; }
  sleep 2
done

# put <path> <body: @file, @- or JSON> <what>: one PUT that must be accepted
put() {
  es -X PUT "http://elasticsearch:9200$1" \
    -H 'Content-Type: application/json' -d "$2" > /dev/null \
    || { echo "error: Elasticsearch rejected the $3 (PUT $1)" >&2; exit 1; }
}

# json_string <value>: the value as a JSON string (passwords are hex here,
# but a typed Kibana password may hold any printable character; control
# characters would go out raw, so they are refused before any PUT below)
json_string() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk 'BEGIN { printf "\"" } { if (NR > 1) printf "\\n"; printf "%s", $0 } END { printf "\"" }'
}

# Access (infra/elk/README.md, "Access"): Logstash writes the log indices
# only; the Kibana admin uses Kibana and reads the logs; elastic is used by
# this script alone.
echo "Applying users and roles..."
put /_security/role/agora_logs_writer @/setup/roles/agora_logs_writer.json "role agora_logs_writer"
put /_security/role/agora_logs_reader @/setup/roles/agora_logs_reader.json "role agora_logs_reader"
printf '{"password":%s}' "$(json_string "$KIBANA_SYSTEM_PASSWORD")" \
  | put /_security/user/kibana_system/_password @- "password of kibana_system"
printf '{"password":%s,"roles":["agora_logs_writer"]}' "$(json_string "$LOGSTASH_ES_PASSWORD")" \
  | put /_security/user/agora_logstash @- "user agora_logstash"
printf '{"password":%s,"roles":["kibana_admin","agora_logs_reader"]}' "$(json_string "$KIBANA_ADMIN_PASSWORD")" \
  | put /_security/user/agora_admin @- "user agora_admin"

# Retention (infra/elk/README.md, "Retention and archive"): an index leaves
# Elasticsearch 7 days after the day in its name (the index template sets
# parse_origination_date; Logstash drops lines older than that), and a
# snapshot of it is deleted 6 days after it was taken, so no log line is
# kept longer than 14 days.
echo "Applying the lifecycle policy..."
put /_ilm/policy/agora-logs @/setup/policies/ilm-agora-logs.json "lifecycle policy"

echo "Applying index template..."
put /_index_template/agora-logs @/setup/templates/agora-logs.json "index template"

# The template reaches only indices created after it; this gives the
# policy to those that already exist. No index yet is not an error.
put '/agora-logs-*/_settings?allow_no_indices=true' '{"index.lifecycle.name":"agora-logs"}' \
  "lifecycle policy on the existing indices"

# Indices made by an earlier version count their age from their creation:
# date them from their names, and delete those older than 7 days now, so
# that the snapshot below cannot take them into the archive.
echo "Reconciling the existing log indices..."
sh /setup/reconcile.sh http://elasticsearch:9200 "$auth" \
  || { echo "error: the existing log indices were not reconciled; nothing was archived" >&2; exit 1; }

echo "Applying the snapshot archive..."
put /_snapshot/agora-logs-archive \
  '{"type":"fs","settings":{"location":"/usr/share/elasticsearch/snapshots"}}' \
  "snapshot repository"
# Expired snapshots are deleted by a task that runs once a day by default,
# which would keep one up to a day too long: run it every hour.
put /_cluster/settings '{"persistent":{"slm.retention_schedule":"0 0 * * * ?"}}' \
  "snapshot retention schedule"
put /_slm/policy/agora-logs-daily @/setup/policies/slm-agora-logs.json "snapshot policy"
# A machine that is off at 01:30 would take no snapshot at all: take one
# at every start too. Elasticsearch takes it in the background.
es -X POST http://elasticsearch:9200/_slm/policy/agora-logs-daily/_execute > /dev/null \
  || { echo "error: Elasticsearch did not start the snapshot of policy agora-logs-daily" >&2; exit 1; }

# Kibana serves HTTPS with the certificate of infra/certs, made for
# localhost: connect to the kibana container under that name, so the
# certificate is checked rather than skipped.
kibana() { curl -sf --connect-timeout 5 --max-time 30 -K "$auth" --cacert /certs/cert.pem --connect-to localhost:5601:kibana:5601 "$@"; }

echo "Waiting for Kibana..."
tries=0
until kibana --max-time 10 -o /dev/null https://localhost:5601/api/status; do
  tries=$((tries + 1))
  [ "$tries" -lt 100 ] || { echo "error: Kibana did not answer within 5 minutes; its log says why" >&2; exit 1; }
  sleep 3
done

# The import creates the "Agora Logs" data view, with the id that the
# saved search and the dashboard refer to.
echo "Importing Kibana saved objects..."
result=$(kibana -X POST "https://localhost:5601/api/saved_objects/_import?overwrite=true" \
  -H 'kbn-xsrf: true' \
  -F file=@/kibana/saved-objects.ndjson) \
  || { echo "error: Kibana refused the import of /kibana/saved-objects.ndjson" >&2; exit 1; }
# Kibana answers 200 even when it could not import an object
case "$result" in
  *'"success":true'*) ;;
  *) echo "error: Kibana did not import every saved object: $result" >&2; exit 1 ;;
esac

echo "Setup complete."
