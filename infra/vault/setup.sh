#!/bin/sh

set -eu

export VAULT_CLIENT_TIMEOUT="10s"
# shellcheck disable=SC2016 # the inner sh expands it
timeout 30 sh -c 'until [ "$(vault read -field=is_self sys/leader 2>/dev/null)" = true ]; do sleep 1; done' 2>/dev/null ||
  {
    echo "Vault is not active" >&2
    exit 1
  }

trap 'vault token revoke -self >/dev/null' EXIT

vault audit enable file file_path=stdout >/dev/null
vault secrets enable -path=secret kv-v2 >/dev/null
vault auth enable approle >/dev/null

vault auth enable userpass >/dev/null

# The operator login of operator.sh. The caller generates the password and
# passes it in the environment (docker exec -e OPERATOR_PASSWORD), so it never
# appears in a command line. CI's own Vault for smoke-prod starts no service
# that reads Vault, and creates none.
vault policy write operator /vault/policies/operator.hcl >/dev/null
if [ -n "${OPERATOR_PASSWORD:-}" ]; then
  printf '%s' "$OPERATOR_PASSWORD" |
    vault write auth/userpass/users/operator password=- token_policies=operator >/dev/null
  echo "the operator login is created"
else
  echo "OPERATOR_PASSWORD is unset: no operator login, so no service can get its secrets from this Vault" >&2
fi

services="core-backend core-db core-frontend core-migrate core-seed-dev core-test-db core-db-test vms-db vms-migrate vms anvil-deployer elasticsearch kibana logstash elasticsearch-setup"

for service in $services; do
  vault policy write "${service}" "/vault/policies/${service}.hcl" >/dev/null

  # A secret_id logs in once, within 10 minutes: operator.sh issues a new one
  # at each start, so one found on disk later opens nothing.
  vault write "auth/approle/role/${service}" \
    token_policies="${service}" \
    secret_id_num_uses=1 \
    secret_id_ttl=10m >/dev/null

  vault kv put -mount=secret "${service}/test" \
    value="test" >/dev/null
done

role_id=$(vault read -field=role_id auth/approle/role/vms/role-id)
secret_id=$(vault write -field=secret_id -f auth/approle/role/vms/secret-id)

token=$(vault write -field=token auth/approle/login \
  role_id="$role_id" \
  secret_id="$secret_id")

VAULT_TOKEN="$token" vault kv get -mount=secret vms/test >/dev/null
echo "the vms AppRole reads vms/test"

if error=$(VAULT_TOKEN="$token" vault kv get -mount=secret core-backend/test 2>&1 >/dev/null); then
  echo "the vms AppRole can read core-backend/test" >&2
  exit 1
fi

case "$error" in *"permission denied"*)
  echo "the vms AppRole cannot read core-backend/test (permission denied)"
  ;;
*)
  echo "expected permission denied on core-backend/test, got:" >&2
  echo "$error" >&2
  exit 1
  ;;
esac

vault write auth/approle/role/vms/secret-id/destroy secret_id="$secret_id" >/dev/null
VAULT_TOKEN="$token" vault token revoke -self >/dev/null
