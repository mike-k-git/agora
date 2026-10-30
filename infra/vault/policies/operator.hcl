# The operator login (userpass "operator"), used by infra/vault/operator.sh at
# each start: it writes the services' secrets and issues each agent a fresh,
# single-use secret_id. It can read the secrets it compares before writing,
# and through a secret_id it could log in as any service, so it is as strong
# as all the service secrets together. It cannot change policies, auth
# methods or the audit log: those need the root token, revoked after setup.
path "secret/data/*" {
  capabilities = ["create", "read", "update"]
}
path "auth/approle/role/+/role-id" {
  capabilities = ["read"]
}
path "auth/approle/role/+/secret-id" {
  capabilities = ["update"]
}
