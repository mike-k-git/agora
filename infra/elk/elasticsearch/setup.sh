#!/bin/bash
set -e

echo "Waiting for Elasticsearch..."
until curl -sf http://elasticsearch:9200/_cluster/health > /dev/null; do
  sleep 2
done

echo "Applying index template..."
curl -sf -X PUT http://elasticsearch:9200/_index_template/agora-logs \
  -H 'Content-Type: application/json' \
  -d @/setup/templates/agora-logs.json

echo "Waiting for Kibana..."
until curl -sf http://kibana:5601/api/status > /dev/null; do
  sleep 3
done

echo "Creating Kibana data view..."
curl -sf -X POST http://kibana:5601/api/data_views/data_view \
  -H 'Content-Type: application/json' \
  -H 'kbn-xsrf: true' \
  -d '{
    "data_view": {
      "title": "agora-logs-*",
      "name": "Agora Logs",
      "timeFieldName": "@timestamp"
    }
  }' > /dev/null

echo "Importing Kibana saved objects..."
curl -sf -X POST "http://kibana:5601/api/saved_objects/_import?overwrite=true" \
  -H 'kbn-xsrf: true' \
  -F file=@/kibana/saved-objects.ndjson > /dev/null

echo "Setup complete."

# http://localhost:5601/app/discover#/?_g=(filters:!(),refreshInterval:(pause:!t,value:60000),time:(from:now-1m,to:now))&_a=(columns:!(),filters:!(),index:'0980f915-8607-4cb9-bc2e-2c5d444409db',interval:auto,query:(language:kuery,query:''),sort:!(!('@timestamp',desc)))
