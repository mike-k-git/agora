#!/bin/sh

set -eu

export VAULT_CLIENT_TIMEOUT="10s"
timeout 30 sh -c 'until [ "$(vault read -field=is_self sys/leader 2>/dev/null)" = true ]; do sleep 1; done' 2>/dev/null ||
  {
    echo "Vault is not active" >&2
    exit 1
  }

trap 'vault token revoke -self >/dev/null' EXIT

vault audit enable file file_path=stdout >/dev/null
vault secrets enable -path=secret kv-v2 >/dev/null
vault auth enable approle >/dev/null

services="core-backend core-db core-frontend core-migrate vms-db vms-migrate vms"

for service in $services; do
  vault policy write "${service}" "/vault/policies/${service}.hcl" >/dev/null

  vault write "auth/approle/role/${service}" \
    token_policies="${service}" >/dev/null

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
