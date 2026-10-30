#!/bin/sh
# Entrypoint of a service that reads its secrets from Vault: loads the env
# file its Vault agent rendered (a tmpfs volume shared with that agent only),
# then runs the command. Also the way into a running container that needs the
# secrets: `docker compose exec vms sh /usr/local/bin/with-secrets.sh pytest`.
set -eu

file=/run/vault/env
if [ ! -s "$file" ]; then
  echo "with-secrets: $file is missing or empty: this container's Vault agent did not render it. Its log says why; a refused login means its single-use secret_id is spent: run the make target that started it again (make dev-detach, make prod)." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090 # rendered at run time by the agent
. "$file"
set +a
exec "$@"
