# vms setup

Running the voting engine's tests. The full stack (vms, its Postgres, Anvil,
and the deployed `Anchors` contract) comes up from the monorepo root with
`make dev` (see the root README). Everything below runs inside the container.
There is no host Python install.

## Prerequisites

- Docker (for the stack via `make dev`)
- `infra/keys/user_pub.pem` and `service_pub.pem` present. The app loads
  Core's public keys at startup and fails fast if they're missing. They're
  gitignored; generate throwaway ES256 pubkeys locally if you don't have Core's.

```bash
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/u.pem \
  && openssl ec -in /tmp/u.pem -pubout -out infra/keys/user_pub.pem
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/s.pem \
  && openssl ec -in /tmp/s.pem -pubout -out infra/keys/service_pub.pem
```

## 1. Bring up the stack

```bash
make dev
```

This starts **vms-db** (host port 5433), **anvil** (host port 8545), and
**anvil-deployer**, which deploys **Anchors** to the deterministic
**ANCHOR_CONTRACT_ADDRESS**. The end-to-end tests drive the real chain, so
Anvil must be live with the contract deployed.

## 2. Run the checks

```bash
make test-vms       # pytest
make lint-vms       # ruff check
make typecheck-vms  # basedpyright
```

All three exec into the running **vms** container. The dev image installs the
**[dev]** extras plus the shell tools **verifier.sh** needs (**jq**, **xxd**),
so nothing is skipped and nothing is installed on the host.
**TEST_DATABASE_URL** reaches the container from **.env.dev** through the dev
overlay.

The **agora_vms_test** database is created by **db-init/test-db.sql** when the
stack first comes up. **conftest.py** reads **TEST_DATABASE_URL** directly (not
through the app's settings) and builds the schema with **create_all**, so no
**alembic upgrade** is needed for tests; only for running the app.

## 2. Host tooling (optional)

**.env.host** exists for host-side tools pointed at the published ports: a DB
client on 5433, **cast** against 8545. It is not used by the test suite. It's
gitignored; copy **.env.host.example** and fill it in if you want it. For psql
specifically, **make psql-vms** is simpler: it runs inside the container.
