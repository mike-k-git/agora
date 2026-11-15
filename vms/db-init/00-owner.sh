#!/bin/bash
# The image runs this file first on a new volume, because it runs the init
# files in name order. The file runs three steps.
#
# 1. It removes the password of the superuser (POSTGRES_USER). The image
#    needs POSTGRES_PASSWORD only for its first start. docker exec reaches
#    the superuser on the socket without a password. The step runs first,
#    so that a later error does not leave a superuser password on the volume.
# 2. It creates the owner (POSTGRES_OWNER_DB_USER) with only CREATEDB and
#    CREATEROLE, and gives it the database POSTGRES_DB.
#    make migrate-check-vms needs CREATEDB. tests/test_grants.py needs
#    CREATEROLE.
# 3. It runs test-db.sql as the owner, so that the owner owns the two test
#    databases. The image runs test-db.sql again after app-role.sh. Its
#    WHERE NOT EXISTS makes that second run a no-op.

set -euo pipefail

if [ -z "${POSTGRES_OWNER_DB_USER:-}" ]; then
  echo "POSTGRES_OWNER_DB_USER is not set" >&2
  exit 1
fi

if [ -z "${POSTGRES_OWNER_DB_PASSWORD:-}" ]; then
  echo "POSTGRES_OWNER_DB_PASSWORD is not set" >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  -v su="$POSTGRES_USER" \
  -v owner="$POSTGRES_OWNER_DB_USER" \
  -v owner_pass="$POSTGRES_OWNER_DB_PASSWORD" \
  -v pg_db="$POSTGRES_DB" <<'EOF'
SELECT format('ALTER ROLE %I PASSWORD NULL', :'su')\gexec
SELECT format('CREATE ROLE %I LOGIN CREATEDB CREATEROLE PASSWORD %L', :'owner', :'owner_pass')\gexec
SELECT format('ALTER DATABASE %I OWNER TO %I', :'pg_db', :'owner')\gexec
EOF

psql -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_OWNER_DB_USER" \
  -d "$POSTGRES_DB" \
  -f /docker-entrypoint-initdb.d/test-db.sql
