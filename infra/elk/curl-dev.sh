#!/bin/sh
# curl with the dev elastic login, for the make targets and checks that ask
# the dev Elasticsearch or Kibana something (make health, make test-smoke,
# infra/elk/tests/shipped.sh). The password is read from the dev env file
# and reaches curl on its standard input, never on a command line.
#
# Usage: curl-dev.sh <curl arguments>
#   ENV_FILE  default .env.dev
# Each request stops after 30 s (5 s to connect); pass --max-time <s> to
# allow a longer one, such as a restore with wait_for_completion.
set -eu

ENV_FILE=${ENV_FILE:-.env.dev}
[ -r "$ENV_FILE" ] || { echo "error: $ENV_FILE cannot be read; it holds ELASTIC_PASSWORD (make init)" >&2; exit 1; }
password=$(grep '^ELASTIC_PASSWORD=' "$ENV_FILE" | head -n 1 | cut -d= -f2-)
[ -n "$password" ] || { echo "error: ELASTIC_PASSWORD is empty in $ENV_FILE; run 'make init'" >&2; exit 1; }
printf 'user = "elastic:%s"\n' "$password" | curl --connect-timeout 5 --max-time 30 -K - "$@"
