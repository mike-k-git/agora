#!/bin/sh
# Checks, on the running dev stack, who can reach the ELK services and how.
# Run with `make test-elk-access` after `make dev-detach`. See
# infra/elk/README.md, section "Access".
#
#   1. Elasticsearch refuses a request without a login, and a wrong password
#   2. the elk network: Elasticsearch, Logstash and Kibana are on it only,
#      and no app container (core-backend, vms, core-frontend, nginx) is on it
#   3. Kibana answers HTTPS with the certificate of infra/certs, and not
#      plain HTTP
#   4. the Kibana login agora_admin works with KIBANA_ADMIN_PASSWORD and
#      reads the logs; it cannot delete them; a wrong password is refused
#
# Usage: access.sh
#   COMPOSE_PROJECT_NAME  default agora
#   ENV_FILE              default .env.dev (holds the dev passwords)
set -eu

PROJECT=${COMPOSE_PROJECT_NAME:-agora}
ENV_FILE=${ENV_FILE:-.env.dev}
CERT=infra/certs/cert.pem
fails=0

pass() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
die() { printf 'ERROR %s\n' "$1" >&2; exit 1; }
# check <wanted> <got> <pass text> <fail text>
check() { if [ "$2" = "$1" ]; then pass "$3"; else bad "$4"; fi; }

for c in core-backend kibana elasticsearch logstash vms core-frontend nginx; do
  docker inspect "$PROJECT-$c-1" >/dev/null 2>&1 || die "$PROJECT-$c-1 does not exist: run 'make dev-detach' first."
done
[ -r "$ENV_FILE" ] || die "$ENV_FILE cannot be read"
admin=$(grep '^KIBANA_ADMIN_PASSWORD=' "$ENV_FILE" | head -n 1 | cut -d= -f2-)
[ -n "$admin" ] || die "KIBANA_ADMIN_PASSWORD is empty in $ENV_FILE: run 'make init'"

# code <curl arguments>: the HTTP status, 000 when nothing answered
code() { curl -s --connect-timeout 5 --max-time 30 -o /dev/null -w '%{http_code}' "$@" || :; }
# as_admin <password> <curl arguments>: as agora_admin, the password on stdin
as_admin() { pw=$1; shift; printf 'user = "agora_admin:%s"\n' "$pw" | curl --connect-timeout 5 --max-time 30 -K - "$@"; }

# 1. no anonymous access
got=$(code http://localhost:9200/agora-logs-*/_search)
check 401 "$got" "Elasticsearch refuses a request without a login (401)" \
  "Elasticsearch answered $got to a request without a login, expected 401"
got=$(code -u elastic:wrong-password http://localhost:9200/_cluster/health)
check 401 "$got" "Elasticsearch refuses a wrong password (401)" \
  "Elasticsearch answered $got to a wrong password, expected 401"

# 2. the elk network
# networks <service>: the networks of its container, one name per line
networks() {
  docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{println}}{{end}}' "$PROJECT-$1-1"
}

for svc in elasticsearch logstash kibana; do
  got=$(networks "$svc")
  if [ "$got" = "agora-elk-network" ]; then pass "$svc is on agora-elk-network only"
  else bad "${svc} is on $(echo $got), expected agora-elk-network only"; fi
done

for app in core-backend vms core-frontend nginx; do
  list=$(networks "$app")
  # An empty list does not hold agora-elk-network, so the check would pass
  if [ -z "$list" ]; then
    die "no network read for $app"
  elif printf '%s\n' "$list" | grep -qxF "agora-elk-network"; then
    bad "$app is on agora-elk-network"
  else
    pass "$app is not on agora-elk-network"
  fi
done

# 3. Kibana over HTTPS, checked against the certificate
got=$(code --cacert "$CERT" https://localhost:5601/login)
check 200 "$got" "Kibana serves its login page over HTTPS, with the certificate of $CERT" \
  "Kibana over HTTPS answered $got, expected 200"
got=$(code http://localhost:5601/login)
# No HTTP answer at all (000): any status, even a redirect, is plain HTTP
check 000 "$got" "Kibana does not answer plain HTTP" "Kibana answered plain HTTP with $got"

# 4. the Kibana login
got=$(as_admin "$admin" -s -o /dev/null -w '%{http_code}' --cacert "$CERT" -H 'kbn-xsrf: true' https://localhost:5601/internal/security/me || :)
check 200 "$got" "agora_admin logs in to Kibana with KIBANA_ADMIN_PASSWORD" \
  "agora_admin with KIBANA_ADMIN_PASSWORD got $got from Kibana, expected 200"
got=$(as_admin "$admin" -s -o /dev/null -w '%{http_code}' 'http://localhost:9200/agora-logs-*/_count' || :)
check 200 "$got" "agora_admin reads the logs" \
  "agora_admin got $got when counting the logs, expected 200"
got=$(as_admin "$admin" -s -o /dev/null -w '%{http_code}' -X DELETE 'http://localhost:9200/agora-logs-does-not-exist' || :)
check 403 "$got" "agora_admin cannot delete a log index (403)" \
  "agora_admin got $got when deleting a log index, expected 403"
got=$(as_admin wrong-password -s -o /dev/null -w '%{http_code}' --cacert "$CERT" https://localhost:5601/internal/security/me || :)
check 401 "$got" "Kibana refuses agora_admin with a wrong password (401)" \
  "Kibana answered $got to a wrong password, expected 401"

if [ "$fails" -eq 0 ]; then echo "RESULT: all passed"; else echo "RESULT: $fails failed" >&2; exit 1; fi
