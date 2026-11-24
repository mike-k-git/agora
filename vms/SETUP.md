# vms setup

This file tells you how to run the tests of the voting engine. The full stack comes up from the
root of the monorepo with `make dev`. Read the root README for that command. The stack holds vms,
its Postgres, Anvil and the deployed `Anchors` contract. Every command below runs inside the
container. There is no Python installation on the host.

## Prerequisites

- Docker, for the stack that `make dev` starts.
- `infra/keys/user_pub.pem`, `infra/keys/service_pub.pem` and `infra/keys/erasure_pub.pem` present. The
  application loads the public keys of Core at startup. It fails immediately when a key is absent.
  The three files are gitignored. Generate three throwaway ES256 keypairs locally when you do not
  hold the keys of Core. `scripts/mint_token.py --private-key-file` signs with them. The engine
  answers 401 to a token signed by any other key.

```bash
openssl ecparam -name prime256v1 -genkey -noout -out infra/keys/user_priv.pem \
  && openssl ec -in infra/keys/user_priv.pem -pubout -out infra/keys/user_pub.pem
openssl ecparam -name prime256v1 -genkey -noout -out infra/keys/service_priv.pem \
  && openssl ec -in infra/keys/service_priv.pem -pubout -out infra/keys/service_pub.pem
openssl ecparam -name prime256v1 -genkey -noout -out infra/keys/erasure_priv.pem \
  && openssl ec -in infra/keys/erasure_priv.pem -pubout -out infra/keys/erasure_pub.pem
```

## 1. Bring up the stack

```bash
make dev
```

This command starts four services. `vms-db` takes the host port 5433. `vms-migrate` runs
`alembic upgrade head` against Postgres before `vms` starts. `anvil` takes the host port 8545.
`anvil-deployer` deploys `Anchors` to the deterministic `ANCHOR_CONTRACT_ADDRESS`. The end-to-end tests
drive the real chain. Anvil must therefore run, and the contract must be deployed.

## 2. Run the checks

```bash
make test-vms       # pytest
make lint-vms       # ruff check . and ruff format --check
make typecheck-vms  # basedpyright
```

All three exec into the running `vms` container. The dev image installs the `[dev]` extras. It also
installs the shell tools that `verifier.sh` needs, which are `bash`, `jq`, `xxd`, `sha256sum`, and `curl`.
No test is therefore skipped, and nothing is installed on the host. `TEST_DATABASE_URL` reaches
the container from `.env.dev` through the dev overlay.

On a new `vms-db` volume, `db-init/00-owner.sh` runs `db-init/test-db.sql`, which creates the
`agora_vms_test` database as the owner. `conftest.py` reads `TEST_DATABASE_URL` directly, and not
through the settings of the application. At the start of each pytest session, it runs
`alembic downgrade base` and `alembic upgrade head` on that database as the owner. The test schema
therefore gets the same grants as the development database. `tests/test_grants.py` checks these
grants.

The test client sends its queries as the runtime role. It takes the user and the password from
`DATABASE_URL`, and the database name from `TEST_DATABASE_URL`. The other fixtures connect as the
owner. After each test, a `TRUNCATE` empties the six tables. The alembic helper refuses a database
whose name does not end in `_test`.

`make lint-vms` and `make typecheck-vms` also take `EXEC_FLAGS=-T`. The pre-push hook at
`.githooks/pre-push` calls them that way. Use the same flag when you call them from a script.

### The migration check

```bash
make migrate-check-vms
```

This command runs against a second database, and never against the development one. It reads
`CHECK_DATABASE_URL`, which the dev Vault agent of `vms-migrate` renders from the owner password in
Vault (README.md, section "Secrets delivered by Vault"). It refuses to run when that variable is
unset. It refuses a database whose name does not end in `_check`. It refuses a value equal to
`DATABASE_URL`.

The command then creates the database from `db-init/test-db.sql`. It runs `alembic downgrade base`,
then `alembic upgrade head`, then `alembic check`. It seeds the result from `alembic/check_seed.sql`.
It downgrades and upgrades once more. A migration that is not reversible therefore fails here, and
not in production.

### The contract checks

```bash
make abi-check      # the ABI in vms/app/ matches the compiled contract
make test-contracts # the Forge tests for Anchors
```

`make abi-check` builds `anvil-deployer`, inspects `scr/Anchors.sol:Anchors`, and compares the result
to `vms/app/Anchors.abi.json`. A difference fails the check. Run it after any change to the contract.

`make test-contracts` runs the Forge tests under the `test` profile, in a one-shot container.

## 3. Work inside the stack

These commands help while you develop. They are not checks.

```bash
make shell-vms      # bash inside the vms container
make psql-vms       # psql on vms-db as the owner, inside the container
make logs-vms       # follow the vms logs
make logs-vms-db    # follow the vms-db logs
make migrate-vms    # alembic upgrade head, against the development database
```

`make logs-vms` shows each log record as one JSON object, with the keys that `infra/elk/README.md`
names under "Format".

The `vms-migrate` compose service runs a database upgrade before `vms` starts. It connects as the
owner of the schema. Compose sets `APP_DB_USER` in that service to `VMS_APP_DB_USER`, the name of
the runtime role. The migration `138d8abe4251` grants that role its privileges. It stops when
`APP_DB_USER` is empty or names the owner. `make migrate-vms` runs the same service against the
development database.

Do not run `alembic` in `make shell-vms`. The `vms` container connects as the runtime role, and
that role cannot change the schema. The test suite does not need `make migrate-vms`, because it
migrates its own database.

## 4. Host tooling (optional)

`.env.host` exists for the host-side tools that point at the published ports. Examples are a
database client on 5433, and `cast` against 8545. The test suite does not use this file. The file
is gitignored. Copy `.env.host.example` and fill it in when you want it. For psql, use `make psql-vms`
instead. That target is simpler, and it runs inside the container.

To load the file, run this command from `vms/`. Then run the tool in the same shell:

```bash
set -a; . ./.env.host; set +a
cast block-number --rpc-url "$RPC_URL"
```

`set -a` exports each variable that the file sets, so the tool sees it. The variables stay set
until the shell closes. The shell reads the file as shell code, so a value with `$`, `&`, `;` or
a space needs single quotes:

```bash
DATABASE_URL='postgresql://vms:<password>@localhost:5433/vms?connect_timeout=5&sslmode=disable'
```

Without the quotes, bash loses or changes the value, and zsh stops reading the file at that line.

## 5. Dependencies

`pyproject.toml` gives one exact version (`==`) to each direct dependency, the `[dev]` extras
included. `constraints.txt` gives one exact version to every installed package, and both
Dockerfiles install with it. To change a version or to add a package:

1. Change the pin in `pyproject.toml`.
2. Run `make constraints-vms` from the root of the repository. It installs `.[dev]` in a throwaway
    `python:3.14-slim` container and writes the result of `pip freeze` to `constraints.txt`. It
    needs network access.
3. Run `make dev-vms`. It rebuilds the image with the new versions.
4. Run the three checks of section 2.
5. Commit `pyproject.toml` and `constraints.txt` together.

`make constraints-vms` installs without the old constraints. Packages that you did not change can
therefore move too. The checks of step 4 decide whether the new set works.

After a pull that changes `constraints.txt`, run `make dev-vms`. A running container keeps the
versions of its own build, and `tests/test_constraints.py` fails until you rebuild.
