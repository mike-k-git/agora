# The Vault agent of anvil-deployer: agent.hcl, except that the rendered file
# and its folder belong to uid 1000 / gid 1000, the user `foundry` that the Foundry image runs as (infra/anvil/Dockerfile.deploy).
# The agent itself stays root, so it can read its login files, which only
# their owner on the host may read.
# One Vault agent per service (docker-compose.base.yml, <service>-vault). Each
# mounts its own login under /vault/run (role_id + a single-use secret_id
# issued by infra/vault/operator.sh) and its own template at
# /vault/agent/env.ctmpl, and renders into the tmpfs volume it shares with its
# service only. It stays running: a tmpfs volume is emptied when its last
# container stops, so a one-shot agent would leave the service nothing.
vault {
  address = "http://vault:8200"
}

auto_auth {
  method "approle" {
    config = {
      role_id_file_path                   = "/vault/run/role_id"
      secret_id_file_path                 = "/vault/run/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
  source               = "/vault/agent/env.ctmpl"
  destination          = "/run/vault/env"
  perms                = "0600"
  user                 = "1000"
  group                = "1000"
  error_on_missing_key = true
}
