#!/bin/bash

set -euo pipefail

if [ -z "${POSTGRES_APP_DB_USER:-}" ]; then
  echo "POSTGRES_APP_DB_USER is not set" >&2
  exit 1
fi

if [ -z "${POSTGRES_APP_DB_PASSWORD:-}" ]; then
  echo "POSTGRES_APP_DB_PASSWORD is not set" >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  -v app_user="$POSTGRES_APP_DB_USER" \
  -v app_pass="$POSTGRES_APP_DB_PASSWORD" \
  -v pg_owner="$POSTGRES_USER" \
  -v pg_db="$POSTGRES_DB" <<'EOF'
SELECT format('CREATE ROLE %I WITH LOGIN PASSWORD %L', :'app_user', :'app_pass')
WHERE NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = :'app_user'
)\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'pg_db', :'app_user')\gexec

SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user')\gexec

SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO %I',
  :'pg_owner',
  :'app_user'
)\gexec
EOF
