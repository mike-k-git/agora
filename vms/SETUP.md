# Setup

Two ways to run the wireframe: **Docker** (self-contained, closest to CI) or **local** (host Python with hot reload, needed for the test suite). Both need three things up: Postgres, an Anvil chain, and the `Anchors` contract deployed. Plus a `.env`.

## Configuration

```bash
cp .env.example .env
```

Defaults target `localhost` and a **fresh** Anvil: `ANCHOR_CONTRACT_ADDRESS` is the address of the first contract deployed by account #0. Deploy once on a clean chain and it matches; redeploy on a used chain and the nonce shifts the address, so update `.env` if you do.

For tests, point `TEST_DATABASE_URL` at a **separate** database (`wireframe_test`). The suite runs `create_all`/`drop_all`, which would otherwise wipe dev data:

```
TEST_DATABASE_URL=postgresql+asyncpg://wireframe:wireframe@localhost:5432/wireframe_test
```

## Docker

```bash

cp .env.example .env

docker compose up -d --build

# deploy Anchors inside the anvil container -> 0x5FbDB2315678afecb367f032d93F642f64180aa3
docker compose exec anvil-node forge create \
  --rpc-url http://localhost:8545 \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  --broadcast src/Anchors.sol:Anchors

# build the schema
docker compose exec api alembic upgrade head
```

API on <http://localhost:8000> (health check: `/healthz`). Postgres `5432`, Redis `6379`, Anvil `8545`.

## Local

Prerequisites: Python 3.14, PostgreSQL, Foundry (`anvil` + `forge`).

```bash
# 1. Postgres role + databases (once)
psql -d postgres -c "CREATE ROLE wireframe LOGIN PASSWORD 'wireframe';"
psql -d postgres -c "CREATE DATABASE wireframe_db   OWNER wireframe;"
psql -d postgres -c "CREATE DATABASE wireframe_test OWNER wireframe;"

# 2. Python env (from wireframe/)
cd wireframe
python -m venv .venv
.venv/bin/pip install -e ".[dev]"

# 3. Load env into the shell (.env lives at repo root)
set -a; source ../.env; set +a

# 4. Chain + contract
anvil &        # or: docker compose up -d anvil-node
( cd ../anvil && forge create \
    --rpc-url http://localhost:8545 \
    --private-key "$ANCHOR_WALLET_PRIVATE_KEY" \
    --broadcast src/Anchors.sol:Anchors )

# 5. Migrate + run
alembic upgrade head
uvicorn app.main:app --reload      # http://localhost:8000
```

## Tests

From `wireframe/`, with the env loaded (local step 3) and Postgres + Anvil + the deployed contract all up:

```bash
.venv/bin/pytest
```

The end-to-end suite (`tests/test_wireframe_lifecycle.py`) drives the **real** chain, so Anvil must be live with `Anchors` at `ANCHOR_CONTRACT_ADDRESS`. `TEST_DATABASE_URL` must be present in the environment; `conftest.py` reads it directly, not through the app's settings. The suite builds its own schema via `create_all`, so no migration step is needed for tests (only for running the app).
