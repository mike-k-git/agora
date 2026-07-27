# vms setup

Running the voting engine's test suite on the host. The full stack (vms, its
Postgres, Anvil, and the deployed `Anchors` contract) comes up from the
monorepo root with `make dev` (see the root README). This file covers only
what's specific to running `vms` tests locally.

## Prerequisites

- `mise` + `uv` (host Python 3.14 tooling)
- Docker (for the stack via `make dev`)
- `infra/keys/user_pub.pem` and `service_pub.pem` present. The app loads
  Core's public keys at startup and fails fast if they're missing. They're
  gitignored; generate throwaway ES256 pubkeys locally if you don't have Core's.

```bash
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/u.pem && openssl ec -in /tmp/u.pem -pubout -out infra/keys/user_pub.pem
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/s.pem && openssl ec -in /tmp/s.pem -pubout -out infra/keys/service_pub.pem
```

## 1. Bring up the stack

```bash
make dev
```

This starts **vms-db** (host port 5433), **anvil** (host port 8545), and
**anvil-deployer**, which deploys **Anchors** to the deterministic
**ANCHOR_CONTRACT_ADDRESS**. The end-to-end tests drive the real chain, so
Anvil must be live with the contract deployed.

## 2. Host env

**mise** loads **vms/.env.host** (not the shared **.env.dev**). It holds the engine's
settings in native names pointed at the host-mapped ports:

```
DATABASE_URL=postgresql+asyncpg://agora_vms:changeme@localhost:5433/agora_vms
TEST_DATABASE_URL=postgresql+asyncpg://agora_vms:changeme@localhost:5433/agora_vms_test
RPC_URL=http://localhost:8545
ANCHOR_CONTRACT_ADDRESS=0x5FbDB2315678afecb367f032d93F642f64180aa3
ANCHOR_WALLET_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
ISSUER=core
USER_TOKEN__PUBLIC_KEY_FILE=../infra/keys/user_pub.pem
USER_TOKEN__AUDIENCE_KEY=cast-withdraw
USER_TOKEN__TYP=voting-user+jwt
SERVICE_TOKEN__PUBLIC_KEY_FILE=../infra/keys/service_pub.pem
SERVICE_TOKEN__AUDIENCE_KEY=open-seal
SERVICE_TOKEN__TYP=voting-service+jwt
```

**.env.host** is gitignored. Copy **.env.host.example** and fill it in.

## 3. Install and run

```bash
cd vms
mise install                  # creates .venv (py3.14, uv)
uv pip install -e ".[dev]"
pytest                        # or: uv pytest
```

The **agora_vms_test** database is created by **db-init/test-db.sql** when the
stack first comes up. **conftest.py** reads **TEST_DATABASE_URL** directly (not
through the app's settings) and builds the schema with **create_all**, so no
**alembic upgrade** is needed for tests; only for running the app.
