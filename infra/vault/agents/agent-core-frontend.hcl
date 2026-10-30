# The Vault agent of core-frontend: agent.hcl, except that the rendered file
# and its folder belong to uid 1001 / gid 1001, the user `nextjs` that the prod image runs as (core/frontend/Dockerfile.prod).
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
  user                 = "1001"
  group                = "1001"
  error_on_missing_key = true
}
