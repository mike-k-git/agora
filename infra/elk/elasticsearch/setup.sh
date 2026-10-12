#!/bin/sh
set -eu

echo "Waiting for Elasticsearch..."
until curl -sf http://elasticsearch:9200/_cluster/health > /dev/null; do
  sleep 2
done

echo "Applying index template..."
curl -sf -X PUT http://elasticsearch:9200/_index_template/agora-logs \
  -H 'Content-Type: application/json' \
  -d @/setup/templates/agora-logs.json > /dev/null \
  || { echo "error: Elasticsearch rejected the index template /setup/templates/agora-logs.json" >&2; exit 1; }

echo "Waiting for Kibana..."
until curl -sf http://kibana:5601/api/status > /dev/null; do
  sleep 3
done

# The import creates the "Agora Logs" data view, with the id that the
# saved search and the dashboard refer to.
echo "Importing Kibana saved objects..."
result=$(curl -sf -X POST "http://kibana:5601/api/saved_objects/_import?overwrite=true" \
  -H 'kbn-xsrf: true' \
  -F file=@/kibana/saved-objects.ndjson) \
  || { echo "error: Kibana refused the import of /kibana/saved-objects.ndjson" >&2; exit 1; }
# Kibana answers 200 even when it could not import an object
case "$result" in
  *'"success":true'*) ;;
  *) echo "error: Kibana did not import every saved object: $result" >&2; exit 1 ;;
esac

echo "Setup complete."
