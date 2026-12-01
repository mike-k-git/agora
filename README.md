*This project has been created as part of the 42 curriculum by edugonza, mkugan, mmillhof, akuzmin.*

# Agora

## Description

Agora is a governance and voting platform for residential buildings (condominiums and homeowners' associations). A building's administrator manages its units and residents; residents vote on the building's decisions; the voting engine seals each result and anchors a fingerprint of it on a public test blockchain. A resident's receipt lets them check that their unit's latest ballot is included in the sealed result, that the decision digest rebuilds from the published figures, and that the signer and the chain commitment match. It does not publish every ballot and is not an independent recount of the totals.

Goal: show how a small community can take decisions online with one vote per unit and a sealed result that can be checked afterwards against a public commitment. This is a prototype for synthetic data only (`DATA_RETENTION.md`): it is not approved for real personal data or for binding decisions.

Key features:
- Accounts with email and password; a building is created on request and approved by a platform operator (superuser).
- Building administration: units, invitations for owners and tenants, memberships, roles (administrator, owner, tenant).
- Motions: draft, publish, scheduled opening, voting with change of mind until the close, automatic close and seal. *(Core runs motions end to end; voting is opt-in at startup (#352). A full vote passed on the local Anvil stack and on Fuji from the school PC (#132).)*
- Verifiable results: a Merkle commitment of the ballots is anchored on Avalanche; each unit's latest ballot gets a receipt that a browser page (`/verify`) or an offline script (`vms/verifier.py`) checks (inclusion in the sealed tree, decision digest, signer, and with chain access the anchored value). The ballots themselves are not published, so a receipt is not a recount.
- Append-only history: decisions and their corrections are new records, never edits.
- Security: HTTPS only, a web application firewall (ModSecurity, OWASP CRS), every secret held in HashiCorp Vault, centralised logs in ELK.
- Privacy: Privacy Policy and Terms of Service pages; account deletion cleans the person's data in Core at once and sends an erasure message to the VMS, which then clears the person's link to their ballots. Delivery is asynchronous and off by default in the example configuration (`ERASURE_DELIVERY_ENABLED=false`); ballots and pseudonymous history are kept.

Full design: `RFC.md` (invariants, decisions), `PRODUCT_ARCHITECTURE.md` (pages and flows), `DATA_RETENTION.md`, `CONTRACTS.md` (API).

---

## Instructions

**For the evaluation**, start the prod stack with [`docs/RUNBOOK.md`](docs/RUNBOOK.md): Part 1 prepares the school PC (clean Docker daemon, data root, ports), Part 2 clones the repository and runs `make evaluate`, and Part 3 is a later start. The sections below are the development setup.

Prerequisites, setup, daily commands, Vault and services follow; Troubleshooting is at the end.

## Prerequisites

- Docker and Docker Compose 2.17+
- Make
- Git
- OpenSSL
- jq
- curl
- Python 3 (`make health` and `make test-smoke-verbose` format JSON with `python3 -m json.tool`)

Tested with Docker 29.6, Docker Compose 5.2, GNU Make 4.3, Git 2.34, OpenSSL 3.0 and jq 1.6 on Ubuntu 22.04, and on Ubuntu 24.04 in CI.

## First-time setup

On a rootless Docker daemon, such as on the school PCs, follow
[Rootless Docker](#rootless-docker) before these steps.

```bash
git clone --recurse-submodules <repo-url> agora
cd agora
cp .env.example .env.dev
# Open .env.dev and fill in the required values
make init
make dev-detach
```

`make init` runs three steps, each of which also exists on its own:

- `make init-keys` creates the three signing key pairs (`user`, `service`, `erasure`) under `infra/keys/` that do not exist yet, and writes each private key, base64-encoded, into its `VMS_*_PRIVATE_KEY_BASE64` line in `.env.dev`.
- `make init-certs` creates the TLS certificate only when `infra/certs/cert.pem` and `key.pem` are both missing (`make certs` always replaces them).
- `make vault-init` initializes the dev Vault.

It is safe to run again: a second run changes nothing. It never repairs a key or a certificate. A pair with one half missing, two halves that do not belong together, a key that is not P-256 or a certificate made for another key stops it with an error, and nothing is changed: something touched files that nothing should touch, and a new key would hide that.

`make dev`, `make dev-detach` and `make dev-vms` run the same checks before every start: each pair matches and `.env.dev` holds exactly those private keys. `make dev` and `make dev-detach` also check that the certificate matches its key. `make test-init` tests all of this.

VMS verifies each token against its own `*_pub.pem` (already referenced by `.env.example`'s `*_TOKEN__PUBLIC_KEY_FILE` entries); Core signs each token with the matching `*_priv.pem`. With voting on, Core signs the token of each ballot it forwards to the VMS with `VMS_USER_PRIVATE_KEY_BASE64` (`core/backend/src/modules/motions/vms-user-token.ts`).

To rotate one key, delete both of its files (`*_priv.pem` and `*_pub.pem`) and run `make init-keys`: it creates a new pair and updates only that line. To do it by hand instead, for example for `service` (the same for `user` and `erasure`):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out infra/keys/service_priv.pem
openssl ec -in infra/keys/service_priv.pem -pubout -out infra/keys/service_pub.pem
openssl base64 -A -in infra/keys/service_priv.pem   # -> VMS_SERVICE_PRIVATE_KEY_BASE64 in .env.dev
```

Either way, then run `make re`: Core reads its private keys and VMS its public keys only when they start, so both must restart to use the new pair.

The certificate is self-signed, so the browser shows a warning on the first visit to
`https://localhost:8443`. Accept the warning to continue.

By default, `make certs` (and so `make init`) covers `localhost` and `127.0.0.1`
only. Give more names through `CERT_SAN`, for example
`make certs CERT_SAN=DNS:localhost,IP:127.0.0.1,IP:10.0.0.5`. For a certificate
from a CA, place it as `infra/certs/cert.pem` and its key as `infra/certs/key.pem`.

A new name also needs its own entry in `server_name` in `infra/nginx/nginx.conf` and
`infra/nginx/nginx.prod.conf`.

`make vault-init` (part of `make init`) starts Vault, initializes it and writes
its unseal key. The "Vault" section below describes the key.

Compose loads tracked development defaults from `.env.example`, then applies
overrides from `.env.dev`. Explicit shell variables retain their normal highest
precedence.

When all containers are up, verify the stack:

```bash
make test-smoke
```

All 17 checks should pass. If anything fails, see Troubleshooting below.

---

## Rootless Docker

A rootless Docker daemon, as on the school PCs, needs two changes on the host,
three lines in `.env.dev` and four in `.env.prod`. Docker Desktop and a rootful
daemon do not need any of them.

**Clone on a local disk.** Use a local disk such as `/goinfre/$USER`. Do not use
a network share such as `sgoinfre`. The share rejects the uid of the Vault
container. Vault then stops with
`error loading configuration from config.hcl: permission denied`.

**Move the data root of the daemon.** A rootless daemon keeps its images and
volumes in `~/.local/share/docker`. They do not fit the home quota. Set
`data-root` in `~/.config/docker/daemon.json`, then restart the daemon:

```json
{ "data-root": "/goinfre/<login>/docker" }
```

```bash
systemctl --user restart docker
```

On a school PC, the login rewrites the file while the daemon starts. The daemon
then keeps `~/.local/share/docker`. Restart the daemon after each login.
`docker info -f '{{.DockerRootDir}}'` prints the path that the daemon uses.

A new data root starts with empty volumes. Run `make vault-init` before the
first start.

**Set the ports and the Docker paths.** A rootless daemon cannot publish a port
below 1024. It keeps its container logs and its socket in other places. Set
these lines in `.env.dev`, and in `.env.prod` for `make prod`:

| Variable | Default | Rootless value |
| --- | --- | --- |
| `NGINX_HTTP_PORT` | dev 81, prod 80 | a port above 1023, for example 8081 |
| `NGINX_HTTPS_PORT` | prod 443 | prod only: a port above 1023, for example 8443 |
| `DOCKER_CONTAINERS_DIR` | `/var/lib/docker/containers` | the data root that `docker info -f '{{.DockerRootDir}}'` prints, then `/containers` |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | `$XDG_RUNTIME_DIR/docker.sock`, written out in full |

With a port other than 443, prod serves `https://localhost:<port>`. The
redirect also sends the browser there. The mail links hold the port. Dev stays
on `https://localhost:8443`.

---

## Daily workflow

```bash
make dev          # start everything (attached, shows logs)
make dev-detach   # start everything (background)
make seed         # add demo buildings and an account per role (password 12345678)
make seed-reset   # empty Core's dev database, then seed again
make migrate-core # reapply pending Core Prisma migrations
make migrate-vms  # reapply pending VMS Alembic migrations
make stop         # stop without removing containers
make stop-dev     # stop dev; refuses unless the running Core is dev (`make stop` stops prod too)
make re           # restart without wiping data
make re-hard      # restart and wipe the dev data (fresh DB)
make vault-reset  # remove only the dev Vault, its data and its key
```

Run all tests:

```bash
make test-smoke   # infrastructure checks (services reachable, DBs connected)
make test-core    # core backend unit/integration tests
make test-core-db # isolated Core migration and schema tests
make test-vms     # VMS unit/integration tests
```

See all available commands:

```bash
make help
```

---

## Vault

Vault keeps its data on a Docker volume. Vault starts sealed. The host does not
publish a Vault port. Every Vault command therefore runs inside the container,
through `docker compose exec vault`.

### Dev

Run `make vault-init` once for each new volume. The target initializes Vault,
writes the unseal key to `infra/vault/unseal.key`, creates an AppRole for
each service and the operator login, whose password it writes to
`infra/vault/operator.pw`. It writes the key immediately after `vault operator
init`. It writes the marker `infra/vault/setup.done` after it creates the
AppRoles. On an initialized Vault with all three files, the target does not
change anything.

A dev Vault set up before the operator login existed has no
`infra/vault/operator.pw`; `make dev` then stops and says so. Run
`make vault-reset`, then `make vault-init`, once. The dev Vault holds nothing
that `make dev` does not write again.

A dev setup from before the Core database logins has no
`CORE_TEST_DB_PASSWORD` in `.env.dev` and no AppRole for `core-seed-dev`,
`core-test-db` or `core-db-test` in its Vault; `make dev` then stops, first
with "CORE_TEST_DB_PASSWORD is empty or missing in .env.dev", then, after
`make init`, with "Could not read the role_id of core-seed-dev". Run
`make init` (it adds `CORE_TEST_DB_PASSWORD` and keeps every value already
set), `make vault-reset` and `make vault-init`, once. The databases keep their data:
their passwords come from `.env.dev` again.

A dev Vault from before the token secrets and the wallet key moved to Vault
has no AppRole for `anvil-deployer`; `make dev` then stops with "Could not
read the role_id of anvil-deployer". Run `make vault-reset` and
`make vault-init`, once; every value comes from `.env.dev` again.

The key file lies beside the Vault data, on the same disk. A key beside the
data is acceptable only in dev. The `vault-unseal` service reads the key file
and unseals Vault on every `make dev`.

`make vault-reset` removes the dev Vault container, its volume, the key and the
marker. It does not remove any other volume. `make clean-volumes` deletes the
key and the marker only after Docker removes the Vault volume. While another
container uses that volume, the target stops and keeps the key.

### Prod

`.env.prod` starts as a copy of `.env.example`. `make prod` starts Core with
voting on. Five values of `.env.prod` decide the chain: the RPC, the chain id,
the contract, the writer and the deploy block. With the Anvil values of the
copy, `vms` does not start, because prod does not have an `anvil` service. For
the evaluation on Fuji, [fuji-evaluation/prod.env](fuji-evaluation/prod.env)
replaces the five lines. [docs/RUNBOOK.md](docs/RUNBOOK.md) holds each
command.

`make vault-init-prod` prints the unseal key and the operator password once.
Store both outside this machine before you continue.

Run `make vault-init-prod` once for each new volume, on the machine that runs
the stack. The target writes neither to a file. The target then asks for the
key. That prompt shows that the operator stored the key. It then generates the
services' secrets inside Vault: they are never in `.env.prod`. `make prod`
asks for the key, then for the operator password, on every start.
`make vault-unseal-prod` asks for the key again after a Vault restart.

`make evaluate` is the one command for a new clone with a complete
`.env.prod`. It creates the TLS certificate when the pair is missing. It runs
the steps of `make vault-init-prod` when Vault is not initialized, and it
then starts the stack. It asks for every value before the build. A first
start asks for the key and for the values below. A later start asks for the
key and for the operator password. `make init-certs`, `make vault-init-prod`
and `make prod` stay as separate steps, and `make prod` does not change.

Three values cannot be generated: the anchor wallet key, `SMTP_PASSWORD`
when `SMTP_USER` is set in `.env.prod`, and `KIBANA_ADMIN_PASSWORD`, the
operator's own Kibana login (user `agora_admin`, at least 12 characters;
[infra/elk/README.md](infra/elk/README.md#access)). While Vault has no value
for them, `make vault-init-prod` and `make prod` ask for them at once: paste
`NAME=value` lines (hidden), then an empty line, for example

```text
ANCHOR_WALLET_PRIVATE_KEY=0x<64 hex digits>
SMTP_PASSWORD=<the SMTP server's password>
KIBANA_ADMIN_PASSWORD=<the Kibana password you choose>
```

A name that is not asked stops it, and nothing is stored. Without a terminal
(CI) the variables of the same names are read instead. Once stored, they are
not asked again. Their lines in `.env.prod`, and those of the other secrets,
are not used; `make prod` says so.

The three signing key pairs are generated inside Vault too. Their public
halves, which VMS reads, are written to `infra/keys/prod/` (git-ignored; dev
uses `infra/keys/`). On every start each file is checked against its private
key in Vault. A missing file is written again from Vault. A file that does not
match stops the start, and nothing is changed. A file left from a Vault that
is gone (new or reset Vault) also stops it: the lost private key cannot be
rebuilt, so move the folder aside (`mv infra/keys/prod infra/keys/prod.old`)
and run `make prod` again: it makes new pairs, and writes the public file of
any key Vault still has from Vault.

#### Rotating a value

`make vault-rotate-prod NAME=<variable>` replaces one value in Vault and
recreates the containers that read it:

| NAME | New value | Restarted |
|---|---|---|
| `JWT_SECRET` | generated; every frontend session ends | core-frontend |
| `CORE_ACCESS_TOKEN_SECRET` | generated; every access token ends | core-backend |
| `SMTP_PASSWORD` | asked, as above | core-backend |
| `VMS_USER_PRIVATE_KEY_BASE64`, `VMS_SERVICE_PRIVATE_KEY_BASE64`, `VMS_ERASURE_PRIVATE_KEY_BASE64` | a new pair; the public file is replaced | core-backend, vms |
| `KIBANA_ADMIN_PASSWORD` | asked, as above; also the way back from a lost one | elasticsearch-setup, which sets it in Elasticsearch: log in to Kibana with the new password to confirm |

It refuses three kinds of value. `ELASTIC_PASSWORD`, `KIBANA_SYSTEM_PASSWORD`
and `LOGSTASH_ES_PASSWORD`: see [infra/elk/README.md](infra/elk/README.md#access).
`ANCHOR_WALLET_PRIVATE_KEY`: the anchor
contract accepts writes only from the wallet that deployed it
(`infra/anvil/src/Anchors.sol`), so a new key needs a new contract first
(new `ANCHOR_CONTRACT_ADDRESS`, `ANCHOR_WRITER_ADDRESS` and `ANCHOR_DEPLOY_BLOCK`
in `.env.prod`), then the new key in Vault. The database passwords: the database
must be changed at the same time (`ALTER USER ... PASSWORD`), or every login
fails. This command rotates none of the three.

Prod keeps its data in volumes of its own: `vault-prod-data`,
`core-db-prod-data`, `vms-db-prod-data`, `es-prod-data` and
`es-prod-snapshots`. Nothing written
while the dev stack runs reaches prod, on the same machine too, and prod's
generated passwords always meet a database created with them.

A prod Vault set up before the Core database logins or the ELK logins existed
stops `make prod` with "Could not read the role_id of core-seed-dev" (or of
`elasticsearch`). Its generated passwords
belong to the prod databases, so the Vault and those databases go together.
This deletes the prod data:

```bash
docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod down
docker volume rm agora_vault-prod-data agora_core-db-prod-data agora_vms-db-prod-data agora_es-prod-data
make vault-init-prod   # prints the new unseal key and operator password once
make prod
```

`make vault-init-prod` stops while the volume `core-db-prod-data` or
`vms-db-prod-data` exists. `make evaluate` stops at the same place when it
initializes a Vault. A new Vault generates new database passwords, and those
volumes keep the old ones. Elasticsearch also keeps the `elastic` password it
first started with, and a new Vault generates a new one. The commands above
remove all three volumes first; the guard does not check `es-prod-data`.

### The root token

`setup.sh` revokes the root token after it creates the AppRoles and the
operator login. The operator login writes secrets and issues logins; it cannot
change a policy, a role or the audit log. Changing those needs a new root
token. Vault 2.1.1 refuses `vault operator generate-root` by default (403,
even with the unseal key); it accepts it only with
`enable_unauthenticated_access = ["generate-root"]` in `infra/vault/config.hcl`,
which this repository does not set. Without it, a policy change means a new
Vault: `make vault-reset` and `make vault-init` in dev. In prod that also
loses the generated database passwords, so plan it with the volume of the
databases.

### Secrets delivered by Vault

Vault delivers every secret, and no Compose file holds one:

- the database passwords: VMS's to `vms-db`, `vms-migrate` and `vms`; Core's
  to `core-db`, `core-migrate`, `core-backend`, and in dev to `core-seed-dev`
  and to the database of `make test-core-db` (`core-test-db`, `core-db-test`).
  The agents build the database URLs;
- to `core-backend`: `CORE_ACCESS_TOKEN_SECRET`, the three signing keys
  (`VMS_*_PRIVATE_KEY_BASE64`) and `SMTP_PASSWORD`;
- to `core-frontend`: `JWT_SECRET`;
- to `vms`, and in dev to `anvil-deployer`: `ANCHOR_WALLET_PRIVATE_KEY`;
- in dev to `core-seed-dev`: `DEV_SUPERUSER_PASSWORD`.

On every start (`make dev`, `make dev-detach`, `make dev-vms`, `make prod`,
`make evaluate`, `make prod-vms`, `make migrate-vms`,
`make migrate-check-vms`, `make migrate-core`, `make test-core-db`):

1. The images are built.
2. `infra/vault/operator.sh` logs in as the operator and writes the secrets
   to `secret/<service>/db` (database passwords) and `secret/<service>/app`
   (the others). Dev takes them from `.env.dev` (`make init` generates the
   passwords and keys). Prod generates them inside Vault, or asks for the values
   it cannot generate (see Prod). A database password already in Vault is
   never changed; a different one stops the start with an error. In dev the
   other values follow `.env.dev`; in prod a value in Vault is kept.
3. It issues each service's agent a role_id and a fresh secret_id under
   `infra/vault/run/<service>/` (git-ignored, owner-only). A secret_id logs
   in once, within 10 minutes.
4. The agent `<service>-vault` logs in with that service's own AppRole and
   renders `/run/vault/env` into a tmpfs volume that only it and its service
   mount. Its policy reads `secret/<service>/*` and nothing else.
5. The agents and their services are recreated, so each one renders and
   reads the current template and values (`make dev` recreates everything).
6. The service starts through `infra/vault/with-secrets.sh`, which loads that
   file. The values are in no Compose file and in no `docker inspect` output.
   The file belongs to the user of the service's image: uid 100 for
   `core-backend` (pinned in `core/backend/Dockerfile.prod`), uid 1001 for
   `core-frontend` (`core/frontend/Dockerfile.prod`), uid 1000 for
   `anvil-deployer` (the Foundry image).

`make evaluate` has another order: it runs steps 2 to 4 before step 1. The
agents use the Vault image and do not need a build. Each agent logs in
directly after `operator.sh`, and every question comes before the build. The
services start after the build and read the files that the agents rendered.

A command started with `docker compose exec` skips the wrapper and has none
of the service's secrets: put `sh /usr/local/bin/with-secrets.sh` in front of
it, as `make test-core`, `make shell-core` and `make superuser-create` do.

A crashed agent cannot log in again with its spent secret_id: run the same
`make` target again. A service that restarts while its agent runs reads the
file again.

To see it: after `make dev-detach`,

```bash
# no password or database URL in the configuration of vms
docker inspect agora-vms-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c -E 'PASSWORD|DATABASE_URL'
# 0
docker logs agora-vms-vault-1 2>&1 | grep rendered
# ... (runner) rendered "/vault/agent/env.ctmpl" => "/run/vault/env"
docker logs agora-vault-1 2>&1 | grep '"path":"secret/data/vms/db"' | grep '"type":"response"' \
  | grep -m1 '"display_name":"approle"' | jq -c '{policies: .auth.policies, values: .response.data.data}'
# {"policies":["default","vms"],"values":{"app_password":"hmac-sha256:...", ...}}
# the agent's read, logged in as vms; Vault logs each value as a hash only
make test-vault
# RESULT: all passed
```

In Kibana the same audit lines are under the container `agora-vault-1`.

---

## Services

| Service | URL (dev) | Description |
|---|---|---|
| Core backend | via NGINX at `/api/core/` | Node/TypeScript Fastify REST API |
| VMS | via NGINX at `/api/vms/` | Python/FastAPI voting engine |
| VMS (direct) | http://localhost:8001 | Same engine, bypasses NGINX for curl (dev only) |
| Frontend | http://localhost:3000 | Next.js (React, TypeScript) |
| NGINX | https://localhost:8443 | Entry point, WAF (ModSecurity, OWASP CRS), routes to services. Port 81 redirects to 8443 |
| Kibana | https://localhost:5601 | Log search and dashboards; login `agora_admin`, password `KIBANA_ADMIN_PASSWORD` of `.env.dev` ([access](infra/elk/README.md#access)). Prod publishes it too, on `127.0.0.1` |
| Elasticsearch | http://localhost:9200 | Log storage (also used by Kibana); login required (dev only) |
| Core DB | localhost:5434 | PostgreSQL (Core) |
| VMS DB | localhost:5433 | PostgreSQL (VMS) |
| Blockchain | localhost:8545 | Local Anvil node (dev only) |
| Vault | not published | Secret store, with one AppRole for each service; delivers every secret (database passwords, token and signing keys, SMTP password, wallet key, ELK passwords) |

Every dev port binds to `127.0.0.1`.

Core exposes `/api/core/health` for liveness and `/api/core/ready` for
PostgreSQL readiness. OpenAPI documentation is available in development at
`/api/core/documentation/`.

Core password authentication exposes public `POST /api/core/auth/register`,
`POST /api/core/auth/login`, `POST /api/core/auth/refresh`, and
`POST /api/core/auth/logout` endpoints. Registration creates only the account
and does not log it in or assign a membership. Login returns an access token
and a one-time refresh credential in an independent family with a fixed
30-day expiry. Refresh rotates that credential without extending the family;
replay revokes the family. Logout is idempotent and family-scoped. Access
tokens already issued remain valid until their normal expiry and verification
clock tolerance. Successful login and refresh responses use
`Cache-Control: no-store`.

Send the access token as `Authorization: Bearer <token>` to the protected
`GET /api/core/auth/me` endpoint. Core is a JSON API and sets no cookies. The
Next BFF exposes only a first-party HttpOnly browser session. That signed
cookie also carries the Core access and refresh credentials: page JavaScript
cannot read them, but whoever holds the cookie can (RFC D18). The BFF refreshes
once per session at a time and never blindly retries a failed refresh. Core access and refresh credentials are never VMS
credentials. The BFF and browser must never hold a VMS service private key or
broad service capability.

`CORE_ACCESS_TOKEN_SECRET` must be base64 that decodes to at least 32 random
bytes; weak and placeholder values fail startup. The value in `.env.example`
is development-only; prod generates its own inside Vault (`make prod`).
This secret belongs only to Core and must not reuse
the frontend `JWT_SECRET` or any VMS key.

---

## Project structure
```
agora/
├── core/
│ ├── backend/ # Core pnpm workspace, Prisma, and Fastify runtime
│ └── frontend/ # Next.js (React, TypeScript) — all user-facing pages; npm, outside the pnpm workspace
├── vms/ # Python/FastAPI — voting engine, Merkle, blockchain
├── infra/
│ ├── nginx/ # NGINX config
│ └── elk/ # Logstash pipeline config
├── docker-compose.base.yml
├── docker-compose.dev.yml
├── docker-compose.prod.yml
├── package.json # Node 24 / pnpm workspace commands (Core only; install from the root)
├── pnpm-workspace.yaml
├── Makefile
├── RFC.md # Invariants, decisions, schema notes, risks
├── PRODUCT_ARCHITECTURE.md # Pages, flows, UX decisions
├── DATA_RETENTION.md # Pre-MVP personal-data deployment gate
└── CONTRIBUTING.md # Branch naming, commits, PR rules, code style
```

---

## Team information

| Member | 42 login | Role(s) | Responsibilities |
| --- | --- | --- | --- |
| Eduardo | edugonza | Project Manager, Infrastructure | planning, progress tracking and team coordination; infrastructure (Vault, ELK, nginx/WAF), mail service, end-to-end flow tests |
| Mikhail | mkugan | Technical Lead, VMS / Voting Engine, Infrastructure | VMS architecture and the Core–VMS contract; VMS (ballots, OPEN and SEAL, anchor finality and recovery, receipts and inclusion proofs, erasure and export, database roles); the `Anchors` smart contract; the offline verifier `vms/verifier.py`, the `/verify` page and the result view; HTTPS, the WAF and its rules, secrets out of the logs, persistent Vault, rootless Docker |
| Matthias | mmillhof | Product Owner, Core Backend, Auth, User Management | Core API and data model; accounts, authentication and sessions; organisations, invitations and memberships; motion authoring/publication and lifecycle integration; erasure delivery, concurrency safeguards and provider/consumer contract tests |
| Oleksandr | akuzmin | Frontend, BFF | Next.js application, its server-side API layer (BFF), screens and forms, server-side rendering, languages, design system, browser support |

## Project management

- **Planning:** the work is split into epics with proposed owners, grouped in dated GitHub Milestones; each epic has a definition of done (for the governance steps: an end-to-end flow test that passes).
- **Tools:** GitHub Issues (epics and tasks), Milestones (dates), Pull Requests with at least one review from another member before merge, and `RFC.md` as the living record of design decisions.
- **Meetings:** Bi-weekly meetings to discuss direction and solve dependencies across responsibilities.
- **Communication:** a Slack channel for quick questions; any design decision is moved to a GitHub Issue or PR so it can be referenced from the code (`CONTRIBUTING.md`).
- **Conventions:** branch naming, Conventional Commits and PR rules in `CONTRIBUTING.md`; CI workflows run the smoke tests of the dev and prod stacks and the VMS suite both on each member's computer AND on Github.

## Technical stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 16 (React 19, TypeScript), Tailwind CSS 4, zod for form validation |
| Core backend | Node.js 24, TypeScript, Fastify 5, Prisma 7 |
| Voting engine (VMS) | Python 3.14, FastAPI, SQLAlchemy 2 (async) + Alembic, web3.py |
| Databases | PostgreSQL 18, one for Core and one for the VMS |
| Blockchain | Solidity contract on Avalanche Fuji (test network); local Anvil node in development |
| Edge | nginx with ModSecurity and the OWASP Core Rule Set, HTTPS only |
| Secrets | HashiCorp Vault, one AppRole per service |
| Logs | Filebeat, Logstash, Elasticsearch, Kibana |
| Deployment | Docker Compose, started with `make` (one command per environment) |
| Tests | Node test runner (Core), pytest (VMS), end-to-end flow tests through the running stack |

**Why these choices:**
- **Two services, Core and VMS.** Core knows who people are (accounts, buildings, roles); the VMS keeps the ballots, keyed by unit, in its own database, so the identity database holds no ballots and the VMS can be checked on its own. The split is about ownership and capabilities, not secrecy against a compromised Core: Core holds the signing keys the VMS trusts (including the service key used for reads), and the VMS keeps the frozen links between people and units until an erasure message arrives. They talk over REST with signed tokens, one key pair per capability (user, service, erasure), each scoped to its own capability.
- **PostgreSQL.** The rules that matter most are enforced by the database itself, not only by the code: for example, the database refuses to delete a motion once it has left draft (append-only history, `RFC.md` I1). That needs transactions, constraints and triggers; PostgreSQL gives all three.
- **Next.js.** One framework for the pages and for a server-side layer (BFF) that keeps the user's tokens out of the browser: the browser only holds an HttpOnly session cookie.
- **Fastify + Prisma for Core.** Fastify gives Core a small plugin-based HTTP layer with shared authentication, explicit request/response schemas and OpenAPI descriptions; its injected requests let the API tests exercise routing and error handling without a network listener. Prisma provides a typed client and a schema/migration workflow for the relational account and building model. It does not replace database concurrency controls: lifecycle locks, atomic transitions, constraints and immutable-history triggers use reviewed PostgreSQL SQL where needed. Tests check those rules against real PostgreSQL, not only mocked repositories.
- **Python + FastAPI for the VMS.** Pydantic models validate every request at the service boundary. SQLAlchemy 2.1 with asyncpg takes the row lock that serializes a ballot change against the seal. web3.py writes each anchor and reads it back from the chain. The Merkle tree uses only `hashlib`. The offline verifier `vms/verifier.py` rebuilds the tree with `hashlib` and needs only `eth-account`, `eth-typing` and `eth-utils` beyond the standard library.
- **Avalanche Fuji.** A public test network: anyone can read the anchored result without our servers, at no cost. The chain stores only a fingerprint of each result, never votes or personal data.
- **Vault, ModSecurity, ELK.** No secret in the repository or in Compose files; requests filtered before they reach the services; one place to search every service's logs, with a retention limit.

## Resources

- Next.js and frontend: [Next.js documentation](https://nextjs.org/docs), [TanStack Query](https://tanstack.com/query/latest/docs), [React Hook Form](https://react-hook-form.com/docs), [zod](https://zod.dev), [OWASP CSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
- Core references: [Fastify validation and serialization](https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/), [Prisma ORM documentation](https://www.prisma.io/docs/orm) (use the version matching Core’s pinned Prisma 7), and [PostgreSQL explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html). Project-specific authority, lifecycle and retention rules are recorded in `RFC.md`, `CONTRACTS.md` and `DATA_RETENTION.md`.
- VMS references: [FastAPI](https://fastapi.tiangolo.com/), [Pydantic](https://pydantic.dev/docs/validation/), [SQLAlchemy 2.1 asyncio](https://docs.sqlalchemy.org/en/21/orm/extensions/asyncio.html), [web3.py](https://web3py.readthedocs.io/), [Foundry](https://getfoundry.sh/).
- [RFC 6962 §2.1](https://www.rfc-editor.org/rfc/rfc6962#section-2.1): the leaf and node prefixes (`0x00`, `0x01`) that keep a ballot leaf hash apart from an internal node hash. The VMS adds `0x02` for roster leaves and `0x03` for the policy leaf.
- [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725): JWT best practices, the reason the VMS pins the accepted algorithm (`JWT_ALGORITHMS = ["ES256"]`).
- [OWASP: Web Application Firewall](https://community.owasp.org/Web_Application_Firewall).
- Infrastructure: HashiCorp Vault, ModSecurity / OWASP CRS and Elastic Stack documentation.

### How AI was used

- Eduardo: Claude (Claude Code) as an assistant for reading and reviewing pull requests, drafting test plans and controls, writing infrastructure scripts and documentation (Vault, ELK, CI), checking claims against the code.
- Mikhail: I used Claude (Claude Code) as a pair engineer for the VMS: design review, PR plans, review of diffs and of other members' PRs, drafts of issue and PR texts, and checks of written claims against the code. Claude did not write implementation code. I made every commit myself.
- Matthias: Codex assisted with reading and reviewing code and PRs, developing Core services and integration wiring, drafting tests and negative controls, diagnosing failures, reconciling branches and preparing documentation. Changes were checked against the source, type checks, builds, API tests and real-database tests; relevant browser flows were also exercised. AI output and passing component tests are not treated as proof of deployed or production acceptance.
- Oleksandr: Claude (Claude Code) for reviewing frontend and BFF code, running browser checks and test scenarios, consolidating information from the code, issues and pull requests, drafting pull request text and, under my review, implementing parts of the frontend, including the translations. I made every commit myself.

## Database schema

Agora keeps its data in two PostgreSQL 18 databases. Core owns `core-db`. The VMS owns `vms-db`. Each service reads only its own database. The VMS holds Core ids by value: motion ids, unit ids and user ids. Each foreign key joins two tables of one database.

A diagram shows the keys and the main fields of each table. `core/backend/prisma/schema.prisma` (26 tables) and `vms/app/models.py` (6 tables) hold the full definitions.

### Core: accounts and buildings

```mermaid
erDiagram
    users ||--o{ refresh_tokens : has
    organizations |o--o{ units : contains
    organizations |o--o{ memberships : has
    units |o--o{ memberships : has
    users |o--o{ memberships : holds
    users |o--o{ organization_admins: administers
    organizations |o--o{ organization_admins: has
    organizations ||--o{ invites : sends
    units ||--o{ invites : targets
    users |o--o{ invites : claims
    users ||--o{ organization_requests : requests
    super_user |o--o{ organization_requests : reviews
    memberships |o--o{ notifications : receives
    motion_status_transitions |o--o{ notifications : announces
    organizations |o--o{ proposals : has
    proposals |o--o{ proposal_reactions : has
    users {
        uuid id PK
        varchar email UK
        varchar password_hash
        timestamptz anonymized_at "the time of the account erasure"
        timestamptz created_at
        timestamptz updated_at
    }
    refresh_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id "Core revokes the family on a replay"
        varchar token_hash UK "a hash of the token"
        timestamptz revoked_at
    }
    organizations {
        uuid id PK
        varchar name
        varchar address
        timestamptz created_at
    }
    units {
        uuid id PK
        uuid organization_id FK
        varchar number "unique within its organization"
        varchar name
    }
    memberships {
        uuid id PK
        uuid user_id FK
        uuid organization_id FK
        uuid unit_id FK "a unit of the same organization"
        enum type "OWNER or TENANT"
        timestamptz valid_from
        timestamptz valid_to "the end of the membership"
    }
    organization_admins {
        uuid id PK
        uuid user_id FK
        uuid organization_id FK
        timestamptz created_at
    }
    invites {
        uuid id PK
        uuid organization_id FK
        uuid unit_id FK
        uuid claimed_by_user_id FK "the user who claimed the invite"
        varchar email "the invited address"
        enum role "OWNER or TENANT"
        varchar token_hash UK "a hash of the token"
        enum status "PENDING, CLAIMED or REVOKED"
        timestamptz expires_at
    }
    super_user {
        uuid id PK "the user id of an operator"
    }
    organization_requests {
        uuid id PK
        uuid requester_user_id FK
        uuid reviewed_by_user_id FK
        varchar organization_name
        enum status "PENDING, APPROVED or REJECTED"
        timestamptz reviewed_at
    }
    notifications {
        uuid id PK
        uuid recipient_membership_id FK
        bigint publication_transition_id FK "with publication_motion_id, one transition"
        uuid publication_motion_id FK
        varchar type
        timestamptz read_at
    }
    proposals {
        uuid id PK "Core does not use it yet"
        uuid organization_id FK
    }
    proposal_reactions {
        uuid id PK "Core does not use it yet"
        uuid proposal_id FK
    }
```

A user joins a building through a membership. The membership names one unit and the role `OWNER` or `TENANT`. When a membership ends, Core sets `valid_to` and keeps the row. Invites and refresh tokens hold only a hash of the token. An account erasure empties the personal fields of `users` and sets `anonymized_at`. Core keeps the row as a key for the history.

Core does not use four tables yet: `proposals`, `proposal_reactions`, `clauses` and `attachments`. The proposals and bylaws screens show only demo data (`core/frontend/src/lib/demo-only.ts`).

### Core: motions and delivery

```mermaid
erDiagram
    organizations |o--o{ motions : holds
    users |o--o{ motions : creates
    users |o--o{ motions : cancels
    clauses |o--o{ motions : "changed by"
    attachments |o--o{ motions : "attached to"
    motions ||--o{ motion_status_transitions : records
    users |o--o{ motion_status_transitions : changes
    motions ||--o| motion_roster_snapshots : freezes
    organizations ||--o{ motion_roster_snapshots : owns
    motion_roster_snapshots ||--o{ motion_roster_units : lists
    units ||--o{ motion_roster_units : "counted as"
    motion_roster_units ||--o{ motion_roster_authorizations : authorizes
    users ||--o{ motion_roster_authorizations : "may vote for"
    motions ||--o{ motion_commands : queues
    motions ||--o| motion_decision_aggregates : "results in"
    motion_commands ||--o| motion_decision_aggregates : seals
    motions ||--o| motion_cancellation_requests : "cancelled by"
    organizations |o--o{ clauses : has
    users ||--o| account_erasure_events : "erased as"
    account_erasure_events ||--o| account_erasure_deliveries : "delivered by"
    motion_commands |o--o{ delivery_attempts : tries
    account_erasure_deliveries |o--o{ delivery_attempts : tries
    motion_commands |o--o{ delivery_recovery_requests : requeues
    account_erasure_deliveries |o--o{ delivery_recovery_requests : requeues
    motions {
        uuid id PK
        uuid organization_id FK
        uuid created_by_user_id FK
        uuid cancelled_by_user_id FK
        uuid clause_id FK
        uuid attachment_id FK
        enum status "10 states"
        enum vote_type "OWNER_VOTING or TENANT_VOTING"
        numeric quorum_threshold
        numeric passing_threshold
        timestamptz opens_at
        timestamptz closes_at
    }
    motion_status_transitions {
        bigint id PK "append-only, one row per status change"
        uuid motion_id FK
        uuid actor_user_id FK
        enum previous_status
        enum new_status
        timestamptz changed_at
    }
    motion_roster_snapshots {
        uuid motion_id PK, FK "one snapshot per motion"
        uuid organization_id FK
        enum quorum_basis "headcount"
        numeric quorum_threshold
        numeric passing_threshold
        timestamptz frozen_at
    }
    motion_roster_units {
        uuid id PK
        uuid motion_id FK "unique together with unit_id"
        uuid unit_id FK
        numeric weight "the vote weight of the unit"
    }
    motion_roster_authorizations {
        uuid id PK
        uuid roster_unit_id FK "unique together with user_id"
        uuid user_id FK "a user who may vote for the unit"
    }
    motion_commands {
        uuid id PK
        uuid motion_id FK "unique together with type"
        enum type "open, seal or cancel"
        enum status "pending, delivered or blocked"
        int attempt_count
        timestamptz next_attempt_at
        timestamptz lease_expires_at "one worker holds a command at a time"
        varchar provider_tx_hash "the transaction hash that the VMS returned"
    }
    motion_decision_aggregates {
        uuid motion_id PK, FK "also the key of the roster snapshot"
        uuid seal_command_id FK, UK
        varchar outcome
        text tally_yes "the exact string from the VMS"
        text tally_no
        bool quorum_met
        varchar sealed_root "the Merkle root of the ballots"
        varchar anchored_tx "the SEAL transaction"
        varchar decision_digest
        varchar signature "the VMS signature over the digest"
        timestamptz verified_at "when Core read the anchor on the chain"
    }
    motion_cancellation_requests {
        uuid id PK
        uuid motion_id FK, UK
        varchar reason_code
        varchar route "local or remote"
        int actor_uid "the Unix user of the recovery command"
        timestamptz created_at
    }
    clauses {
        uuid id PK "Core does not use it yet"
        uuid organization_id FK
    }
    attachments {
        uuid id PK "Core does not use it yet"
    }
    account_erasure_events {
        uuid id PK
        uuid subject_id FK, UK "the erased user, at most one event"
        varchar type
        int schema_version
        timestamptz erased_at
    }
    account_erasure_deliveries {
        uuid event_id PK, FK
        enum status "pending, delivered, duplicate or blocked"
        int attempt_count
        timestamptz next_attempt_at
        timestamptz lease_expires_at
    }
    delivery_attempts {
        uuid id PK
        uuid motion_command_id FK "either this field or erasure_event_id"
        uuid erasure_event_id FK
        enum state "claimed, dispatching, unresolved or responded"
        varchar outcome
        timestamptz observed_at
    }
    delivery_recovery_requests {
        uuid id PK
        uuid motion_command_id FK "either this field or erasure_event_id"
        uuid erasure_event_id FK
        varchar action
        varchar reason_code
        int actor_uid "the Unix user of the recovery command"
        timestamptz created_at
    }
```

A database trigger writes one `motion_status_transitions` row for each status change of a motion. A second trigger rejects every update and delete on that table. The history is append-only. When a motion opens, Core freezes its roster in three tables. They hold the units, their weights and the users who may vote for each unit.

Core queues each open and seal call to the VMS as a row of `motion_commands`. A worker leases the row and sends the call. Core logs each try in `delivery_attempts`. Core sends erasure messages to the VMS the same way, through `account_erasure_deliveries`. An operator command can write a cancel row. A worker does not send it yet.

`motion_decision_aggregates` holds the sealed result. Core writes the row only after it reads the anchor on the chain. On Fuji, Core reads at a finalized block. On Anvil, it reads at the latest block.

### VMS

```mermaid
erDiagram
    motion ||--o{ roster_entry : lists
    motion ||--o| roster_commitment : "committed as"
    motion ||--o{ ballot_event : receives
    motion ||--o| decision : "sealed as"
    roster_commitment ||--o{ decision : "counted against"
    motion {
        uuid id PK "the Core motion id"
        enum motion_status "anchoring, open, sealing, sealed or cancelled"
        enum quorum_basis "weight or headcount"
        numeric threshold
        numeric quorum_threshold
    }
    roster_entry {
        uuid id PK
        uuid motion_id FK "unique together with user_id and unit_id"
        uuid unit_id "the Core unit id"
        uuid user_id "the Core user id, null after an erasure"
        numeric weight
    }
    roster_commitment {
        uuid id PK
        uuid motion_id FK, UK
        varchar merkle_root "the roster root that OPEN anchors"
        varchar anchored_tx "the OPEN transaction"
        varchar signature
        timestamptz frozen_at
    }
    ballot_event {
        uuid id PK
        uuid motion_id FK
        uuid unit_id "the Core unit id"
        enum choice "yes, no or withdrawn"
        numeric weight
        varchar leaf_hash "the Merkle leaf of this ballot"
        bigint seq "the order of the ballot events"
        timestamptz cast_at
    }
    decision {
        uuid id PK
        uuid motion_id FK, UK
        uuid roster_commitment_id FK
        enum outcome "passed, failed or no_quorum"
        numeric tally_yes
        numeric tally_no
        bool quorum_met
        varchar sealed_root "the ballot root, inside the anchored digest"
        varchar anchored_tx "the SEAL transaction"
        varchar signature
        timestamptz sealed_at
    }
    erased_subject {
        uuid subject_id PK "the Core user id of an erased account"
        uuid event_id UK "the Core erasure event"
        varchar type
        int schema_version
        varchar erased_at "the timestamp string from Core"
    }
```

The VMS does not hold names or email addresses. It keys each ballot by unit. `roster_entry.user_id` holds the Core user id until an account erasure sets it to null. `erased_subject` records the erasure. At OPEN, the VMS anchors the Merkle root of the roster on the chain. At SEAL, it anchors the decision digest, which covers the ballot root, the tallies and the outcome.

The runtime role of the VMS has `SELECT` and `INSERT` on the six tables. It has `UPDATE` only on two columns: `motion.motion_status` and `roster_entry.user_id`. It does not have `DELETE`. The database therefore rejects any change to a stored ballot, commitment or decision (`vms/alembic/versions/138d8abe4251_grant_the_runtime_role_only_what_vms_.py`).

## Features list

### Core

Built by Matthias.

| Feature | What it does |
|---|---|
| Accounts | Sign up and sign in with email and password. Core hashes passwords with Argon2 (#56) |
| Sessions | Use short-lived access tokens and single-use refresh tokens. Reusing a refresh token revokes its session chain (#62) |
| Buildings | Manage organisations, units, invitations and memberships, and request a new building (#90, #98) |
| Access by date | Membership starts and ends govern access to the building and unit (#143) |
| Invitations | Only a signed-in account with the invited email can claim the invitation. A mismatch leaves the invitation available (#424) |
| Motions | Create, edit and publish drafts. With voting enabled, scheduled jobs send OPEN and SEAL to the VMS (#148, #251, #264, #315) |
| Results and receipts | Core verifies the signed tally and the OPEN and SEAL commitments before storing the result. It serves unit receipts to accounts authorized by the frozen roster (#325, #327) |
| Notifications | Eligible residents receive a notice when a motion is published (#345, #362) |
| Profile | Edit your first and last name (#319) |
| Account export | Download account data as JSON, including the unit ballot history supplied by the VMS (#336, #358) |
| Account erasure | Confirm with the current password. Core commits the erasure before sending the confirmation mail. When erasure delivery is enabled, Core also sends the VMS an event to clear the account's roster links (#84, #96, #97, #110, #279) |
| Log redaction | Core omits passwords and email addresses from the auth and erasure logs covered by its regression tests (#222) |

### Frontend

Built by Oleksandr. Each feature works against Core on the evaluated build, unless it says otherwise.

| Feature | What it does |
|---|---|
| Sign-up and sign-in | Accounts, Terms and Privacy accepted at sign-up, session kept in a cookie and refreshed |
| Profile | First and last name, edited against Core (#323) |
| Joining a unit | An invitation link or a bare code. Only the account with the invited email can use it. Someone who already has a building enters the code from Settings, "Join another building" (#368, #412, #417, #424, #426) |
| Building administration | Building name and address, units, inviting owners and tenants, managing residents |
| Account deletion | Password confirmation, with an honest message when the outcome is unknown (#309) |
| Account export | Downloads the account's data as a JSON file (#360) |
| Notifications | A bell with the unread count, a list read in pages, marked read in batches (#360, #365) |
| Motions | Drafts: create, edit, publish and list. Under "Passing threshold" the form says what the value typed means: below 50% a motion can pass with more No than Yes, at 50% a tie passes, at 100% one No fails it. A draft whose opening time has passed says so and offers "Edit draft" instead of "Publish" (#308, #315, #417) |
| Ballots | Cast, change and withdraw until the close. After a reload the page shows how each unit voted in this tab, with its confirmation code. Signing out and deleting the account forget it (#312, #335, #417) |
| Languages | English, German and Russian, chosen by the saved choice, then the browser, then English; a switcher in the header, the footer and settings (#324) |
| Public pages | Landing, sign-in, Privacy, Terms and `/verify` rendered on the server, with `robots.txt`, a sitemap and link previews (#335) |
| Signed-in pages on the server | Every page of the panel arrives as complete HTML and reads without JavaScript, except relative times and the header menus (#402, #404) |
| Design system | The gallery `/components` and the design file, both checked against the CSS by tests (#406) |
| Readable refusals | When Core refuses something without naming a reason, the page says why and what to do, in English, German or Russian (#417) |
| Write protection | The BFF refuses every write that comes from another site (#332) |
| Dashboard | The administrator's estate: units, occupied and vacant units and residents for each building |
| Building requests | Asking for a new building |
| Deleting a building | The danger zone states the rule, disables the button while the building has residents, and explains Core's 409 in the page's language (#389, #403) |
| Demo mode | `USE_MOCK_DATA=true` shows the whole product on a store shaped like Core |

### Voting engine and blockchain

Built by Mikhail.

| Feature | What it does |
|---|---|
| Ballots | Cast, change and withdraw for each unit until the close, with only the latest ballot in the count (#22, #54, #311) |
| OPEN | The VMS freezes the roster and anchors its Merkle root on the chain (#22, #68) |
| SEAL | The VMS compares the roster with its anchor, counts the ballots, signs the decision digest and anchors it (#22, #101, #120, #269) |
| Finality on Fuji | The VMS returns the anchor transaction of OPEN and SEAL only after its block is final (#283) |
| Anchor recovery | On a retry, the VMS reads its slot on the chain. A binary search over the blocks then finds the anchor transaction (#290) |
| Anchors contract | A Solidity contract on Avalanche Fuji that accepts a commit only from its writer (#22, #58, #100) |
| Receipts | A receipt for each unit whose latest ballot is yes or no, with a Merkle inclusion proof that `vms/verifier.py` verifies offline (#22, #120) |
| Receipt check page | The public page `/verify` verifies a receipt in the browser (#301) |
| Result view | The sealed result and the receipt buttons on the motion page (#337) |
| Erasure in the VMS | The VMS sets the user id of an erased account to null in every roster (#93, #144, #149) |
| Ballots for the export | The VMS returns the ballots of a subject for the account export (#331) |
| Database roles | A runtime role that inserts rows and updates only two columns, and an owner role without superuser rights (#174, #373) |
| Cancel | The VMS records a cancelled motion and rejects a cancel after SEAL starts (#122). Core does not send it yet: see Known limitations |

### Infrastructure

Built by Mikhail.

| Feature | What it does |
|---|---|
| HTTPS | Every external connection uses HTTPS (#129) |
| Web application firewall | ModSecurity with the OWASP Core Rule Set blocks at paranoia level 2. It does not apply the level 2 rules to fields of ordinary text (#130, #363, #378, #379) |
| Secrets out of the logs | The WAF audit log does not hold passwords or invite tokens. The nginx log does not hold invite tokens (#130, #215, #372) |
| Vault | Persistent Vault with one AppRole for each service (#141) |
| Rootless Docker | The dev and prod stacks start under rootless Docker on the school computers (#356) |

### Secrets, logs, mail and test suite

Built by Eduardo.

| Feature | What it does |
|---|---|
| Secrets from Vault | Every database password, token secret and the wallet key reach their service from Vault when it starts; no Compose file holds a secret (#282, #285, #289, #291) |
| Logs | Logstash puts every service's logs into one format, Kibana searches them behind a password, and the logs are kept for 7 days (#164, #306) |
| Sign-in limits | nginx limits how often one address may try to sign in or register (#230) |
| Mail | Core's account mail service; Mailpit shows the mails sent, on the server machine only (#273) |
| Building requests | Requesters can see the status and rejection reason after signing back in, and withdraw their own pending request (#439) |
| Operator account | A superuser reviews building requests through a port open only on the server machine, created with `make superuser-create` (#247, #248, #250) |
| Demo data | Demo buildings and accounts for dev and the evaluation (#284) |
| Legal pages | Privacy Policy and Terms of Service, accepted at sign-up (#243) |
| Deleting a building | Core deletes a building only while nothing hangs on it; otherwise it refuses with 409 and changes nothing (#389) |
| Flow test suite | An automatic test suite follows a user from sign-up to joining a building on a throw-away copy of the whole stack; each test was also run against a deliberately broken version (#328) |

### Known limitations

Shown in the interface or built in one service, but not served end to end on the live stack:

- **Dashboard lists:** the open motions, proposals and recent activity on the dashboard come only from the demo store; Core does not serve them yet. The administrator's estate summary works on the live stack.
- **Cancelling a motion:** demo store only. Core does not serve it, so the motion page on the live stack shows no cancel button (#415, #422). The VMS already handles a cancel (#122), but Core does not send it.
- **Bylaws, Proposals, Chat and Search:** screens on the demo store, hidden on the live stack until their Core routes exist.
- **Security settings:** two-factor sign-in and changing the password are drawn in Settings but hidden on every stack, because Core serves neither. Two-factor sign-in was dropped from the scope of the evaluation (#199).

## Modules

The team claims 20 points: 7 major modules (2 points each) and 6 minor modules (1 point each).

| Module | Type | Points | Built by |
| --- | --- | --- | --- |
| Use a framework for both the frontend and backend | Major | 2 | Oleksandr, Matthias, Mikhail |
| Use an ORM for the database | Minor | 1 | Matthias, Mikhail |
| Backend as microservices | Major | 2 | Mikhail, Matthias |
| WAF/ModSecurity (hardened) + HashiCorp Vault | Major | 2 | Mikhail, Eduardo |
| Infrastructure for log management using ELK | Major | 2 | Eduardo |
| Support for multiple languages | Minor | 1 | Oleksandr |
| Server-Side Rendering (SSR) | Minor | 1 | Oleksandr |
| Custom-made design system | Minor | 1 | Oleksandr |
| Support for additional browsers | Minor | 1 | Oleksandr |
| GDPR compliance features | Minor | 1 | Matthias, Oleksandr, Mikhail, Eduardo |
| An organization system | Major | 2 | Matthias, Oleksandr |
| Store tournament scores on the Blockchain | Major | 2 | Mikhail, Matthias |
| Modules of choice: verifiable vote receipts | Major | 2 | Mikhail, Matthias |
| **Total** | | **20** | |

### Use a framework for both the frontend and backend (Major, 2)

**Why.** Each part of Agora uses a framework that fits its job. Next.js serves the pages and a server-side layer (BFF) that keeps the tokens out of the browser. Fastify gives Core plugins, request schemas and OpenAPI. FastAPI gives the VMS validated request models.

**How.** The pages and the BFF routes are in `core/frontend/src/app`. Core builds its app in `core/backend/src/app.ts`. `core/backend/src/index.ts` adds the voting and export routes. The VMS app starts in `vms/app/main.py`.

### Use an ORM for the database (Minor, 1)

**Why.** A typed model and versioned migrations keep each schema in one place.

**How.** Core uses Prisma 7 (`core/backend/prisma/schema.prisma` and its migrations). The VMS uses SQLAlchemy 2.1 with Alembic (`vms/app/models.py`, `vms/alembic/versions/`). Core adds reviewed SQL for its triggers and row locks. The VMS takes its locks through SQLAlchemy.

### Backend as microservices (Major, 2)

**Why.** Each service owns one job and one database. Core knows who people are. The VMS keeps the ballots, keyed by unit, in its own database.

**How.** Core calls the VMS over REST. Core signs each call with an ES256 token. The VMS holds only the public keys of Core. It cannot mint a token. Each capability has its own key pair: user, service and erasure. `CONTRACTS.md`, `vms/API.md` and the shared fixtures in `contracts/` hold the contract between the two services.

### WAF/ModSecurity (hardened) + HashiCorp Vault (Major, 2)

**Why.** Every request passes a firewall before it reaches a service. The repository and the Compose files do not hold any secret.

**How.** nginx runs ModSecurity with the OWASP Core Rule Set. It blocks at paranoia level 2 (`infra/nginx/modsec/`). `infra/nginx/waf-smoke.sh` sends attacks that must fail and app requests that must pass.

Vault gives each service its own AppRole and its own secret path (`infra/vault/`). A Vault agent renders the secrets of each service into a file inside its container. `make test-vault` checks that a service cannot read the path of another.

### Infrastructure for log management using ELK (Major, 2)

**Why.** One place holds the logs of every service, the decisions of the WAF among them.

**How.** Filebeat sends the container logs to Logstash. Logstash parses them into Elasticsearch. Kibana shows them with a saved search of the WAF rejections.

An index lifecycle policy deletes the logs after 7 days. A snapshot policy archives them every night and keeps each snapshot for 6 days (`infra/elk/elasticsearch/policies/`). Elasticsearch, Logstash and Kibana each need their own password from Vault. Prod publishes Kibana only on `127.0.0.1`.

### Support for multiple languages (Minor, 1)

**Why.** One building can have residents with different languages.

**How.** The frontend has an i18n system with typed dictionaries for English, German and Russian (`core/frontend/src/lib/i18n/`). A switcher is in the header, the footer and the settings. The language comes from the saved choice, then the browser, then English. Core answers in English. The BFF puts every refusal it knows into the language of the request, and any other Core sentence stays in English. Where Core's sentence names no reason, the BFF gives one and says what to do (#417).

### Server-Side Rendering (SSR) (Minor, 1)

**Why.** A page must be readable before any script runs, on a slow phone too. A link to a public page must show a preview in a chat app or a search result.

**How.** Next.js renders the public pages on the server, in the language of the request: `/`, `/login`, `/register`, `/privacy`, `/terms` and `/verify`. Each page carries its title, description and Open Graph data. `robots.txt` and `sitemap.xml` are generated (#335). Every signed-in page is rendered on the server too (#402): the page reads what its screen shows first with the same functions as the API routes, and hands the answers to the client cache, so the browser does not ask again. With JavaScript off a page shows 95 to 100% of its text. A render never refreshes the session, because Core revokes the whole token family when a refresh token is spent twice and a render cannot write the cookie that keeps the new one (#404). On a phone without JavaScript a row of the sidebar's links replaces the slide-in menu. `core/frontend/docs/SSR.md` lists each page and what it reads on the server.

### Custom-made design system (Minor, 1)

**Why.** One set of parts keeps every screen consistent in two themes and three languages.

**How.** A palette of ten colours, each with a light and a dark value, and 28 colour roles set in `core/frontend/src/app/globals.css`; in the design file each role points at a palette colour. Every text pair reaches WCAG AA, held by a test. Four typefaces with a type scale, one radius base, one icon set (Lucide) with rules for its use, and layout rules from 360 px up. The components of `core/frontend/src/components/ui/` with their variants, and more than 20 components written for Agora: the form fields, the page frame, the record cards, the loading, empty and error states, the badges and the date components (#369, #388). The gallery `/components` shows the system in production, and `core/frontend/design/agora-design-system.figcraft` holds it as a design file with its components and screens in both themes, with a PDF of each page. A test opens the design file and fails when a colour, a role or a radius differs from the CSS (#406). `core/frontend/docs/DESIGN-SYSTEM.md` describes it.

### Support for additional browsers (Minor, 1)

**Why.** Residents use the browser they already have.

**How.** Firefox, Brave and Safari are checked beside Chrome with the same steps, accounts and data: Firefox and Brave by automated runs, Safari 26.5 by hand on macOS 26. Two faults were found and fixed (#407): in Safari, the date and time joined with "at" made the server's text differ from the browser's and broke the page's hydration; in Brave, focus rings in the sidebar were cut off, which held in every browser. `core/frontend/docs/BROWSERS.md` records the versions, the steps and the known differences of controls that a browser draws itself, and what Safari does by default (Tab skips links). `core/frontend/docs/MANUAL-BROWSER-TEST.md` is the procedure to add a browser, and says how to switch JavaScript off in each (Safari: the Develop menu): 19 steps, each with a "Works" and a "Looks" mark against Chrome (#367). Edge is not checked yet.

### GDPR compliance features (Minor, 1)

**Why.** Agora holds the personal data of residents. The GDPR gives each resident rights over that data.

**How.** In the settings, a user downloads their data as a readable JSON file (`POST /auth/account-export`). On the same page, the user deletes the account after a password confirmation. Core sends a confirmation mail after an export and after an erasure. When `ERASURE_DELIVERY_ENABLED=true`, the VMS then removes the link between the person and their ballots. The Privacy Policy says what stays and why (`core/frontend/content/legal/`).

### An organization system (Major, 2)

**Why.** A building is the organization of Agora. Its admin manages the units and the residents.

**How.** A user requests a building (`POST /organizations/requests`). A superuser approves it. An admin edits the name and the address, adds units, invites owners and tenants, and ends memberships. Every member can read the building and its published motions. Only the admins can read the drafts. An admin can delete a building (`DELETE /organizations/:id`) together with its drafts, invites, units and admin assignments. Core answers 409 when a motion went past draft or when the building has memberships, proposals or clauses. The settings page states this rule, disables the button while the building has residents, and shows Core's refusal in the page's language (#403).

### Store tournament scores on the Blockchain (Major, 2)

**Why.** Agora does not have tournaments. The result of a vote takes the place of the tournament score. The chain gives a public timestamp and a slot that the VMS cannot rewrite. Anyone can then compare a published result with the chain, without the servers of the team.

**How.** The Solidity contract `Anchors` (`infra/anvil/src/Anchors.sol`) runs on Avalanche Fuji, chain 43113, at `0x44B93c194EEa884bf963f19298f5E7F939DCc1B9`. Snowtrace shows its verified source. At OPEN, the VMS commits the Merkle root of the frozen roster. At SEAL, it commits the decision digest, which covers the ballot root, the tallies and the outcome. On Fuji, the VMS returns the anchor transaction of OPEN and SEAL only after its block is final. In development, a local Anvil node runs the same contract.

**Record, manage, retrieve.** `commit()` records one value for each motion and kind. Only the writer that the deployment sets can commit. A slot accepts a value only once. It never accepts a zero value. The public getter `commitments(subjectId, kind)` and the `Committed` event return the values. Before Core accepts a result, it reads both slots: at a finalized block on Fuji, at the latest block on Anvil.

**Integrity and immutability.** The contract does not have a function that updates or deletes a value. `writer` is `immutable`. The SEAL slot holds a digest over the whole decision. A change to any figure therefore gives a different digest.

**Limits.** The contract holds only two hashes for each motion. It does not hold any vote or personal data. The chain does not give ballot secrecy or a recount. It does not prove what the VMS did before the seal.

### Modules of choice: verifiable vote receipts (Major, 2)

**Why we chose it.** A secret ballot hides each vote. A resident therefore cannot see their own vote in the published result. A receipt gives the resident evidence without a list of ballots. It lets a resident find the latest ballot of their unit in a result that cannot change after the seal.

**Technical challenges.**

- The ballots form a SHA-256 Merkle tree with the domain prefixes of RFC 6962. A leaf hash therefore never passes as a node hash.
- One signed digest binds the outcome, the tallies, the quorum, the ballot root, the roster root and the motion parameters.
- A ballot can change until the close. A row lock orders each ballot change against the seal.
- Three programs build the same bytes: the VMS, `vms/verifier.py` and the `/verify` page. Shared byte vectors in `contracts/` keep the three equal.
- The `/verify` page accepts the contract of a receipt only from its own trusted list. `vms/verifier.py` takes the address from its `--contract` option.
- Core does not trust the VMS for a result. It rebuilds the roster root from its own frozen roster, and it rebuilds the digest from the published figures. It recovers the signer of the digest and reads both slots of the chain. Core stores the result only when all of them agree (`core/backend/src/modules/motions/decision-verifier.ts`).

**Value for the project.** A resident verifies three facts without the backend of Agora:

- The latest ballot of their unit is in the sealed tree.
- The published figures rebuild the signed digest.
- The writer of the contract signed that digest.

The `/verify` page runs each check in the browser. It reads the writer and the anchor from the chain itself, and it does not call the backend of Agora. With `--rpc`, `--contract` and `--chain-id`, `vms/verifier.py` verifies the same three facts without the page. `vms/verifier.sh` verifies the first two facts offline. With an RPC URL, the contract address and the chain id, it also compares the rebuilt digest with the seal slot of the contract. It does not verify the signature. A receipt stays valid after an account erasure, because the VMS keys each ballot by unit.

**Why it is Major.** The module is separate from the blockchain module. The blockchain module is the contract and the two anchors of a motion. This module is the ballot tree, the inclusion proof, the signed digest, the receipt format and three verifiers. The ballot inclusion path and decision digest can be checked offline. With `--signer`, `vms/verifier.py` also checks the signature against a trusted address supplied by the caller. Verifying the on-chain commitment and the contract writer requires a chain read. The module covers the VMS, Core and the frontend, and the main claim of Agora depends on it.

**How.** At SEAL, the VMS builds the ballot tree and signs the decision. Core serves a unit receipt to a signed-in account authorized for that unit in the motion's frozen roster (#325, #327). The resident downloads it from the motion page and loads the file on `/verify`. The file holds the receipt inside an envelope, and the two scripts read only the receipt. Save the download as `receipt-download.json` and extract it with `jq -e .receipt receipt-download.json > r.json`. Run `bash vms/verifier.sh "$(cat r.json)"` to check the inclusion path and digest locally. For the signature check, set `TRUSTED_SIGNER` to the writer address obtained independently of the download, then run `python3 vms/verifier.py r.json --signer "$TRUSTED_SIGNER"`. [`vms/RECEIPT.md`](vms/RECEIPT.md) shows each hash of the check, with one shell command for each.

**Limits.** A receipt does not publish every ballot. It does not prove that the tallies match the ballots. It is therefore not a recount (`vms/verifier.py`, module docstring).

## Individual contributions

### Oleksandr

Frontend and BFF: every screen above, the session handling, the languages, server-side rendering of the public and signed-in pages, the design system and its design file, the browser checks, the fixes from the hand test of the stand with voting on (#417), and the tests that hold the BFF to Core's contract. With Matthias, the rehearsal of account erasure end to end on the dev stack, from the export to the VMS tombstone and the receipt check (#419).

**Challenges.**
- A write can succeed even when its answer never arrives. Telling someone their ballot failed could be false, and resending it could overwrite a co-owner's newer ballot. So the BFF never replays a write, and the screens say plainly when the outcome is unknown.
- Server-rendering the signed-in pages meant reading Core during a page render, where the session cookie cannot be written. A refresh there would spend the refresh token and lose its successor, and Core would then sign the person out. A render therefore uses only the stored access token, and only with a minute left; everything a render can reach refuses to refresh (#402, #404).
- Core gives no read of a voter's own ballot, so after a reload a voter could not tell whether their vote was in. The confirmation is now kept in the browser tab, by account, motion and unit, and the page says it knows this tab only. Signing out and deleting the account clear it, so on a shared computer the next person does not see the vote (#417).
- One server process answers many people at once, so a language cannot be a shared constant. Every screen reads its dictionary from the request, and form errors follow a change of language.
- Core rotates the refresh credential on every use. Two requests that arrive together would each spend it, and the second would sign the person out. The BFF gives the late request the successor for one minute, and forgets it at sign-out, so an old cookie cannot bring a session back.
- An invitation link carried its token in the query, so the token reached the nginx log. The link now keeps it in the fragment, which the browser never sends. The token survives a sign-in on the way, and the form takes it out of the address once it has read it (#368).

### Mikhail

VMS, blockchain and infrastructure: the features of the "Voting engine and blockchain" and "Infrastructure" tables above, the Core–VMS contract in `vms/API.md`, and the tests of the VMS.

**Challenges.**
- A ballot that arrived during the seal could get 201 and still be absent from the sealed root. Cast, withdraw and seal now take the same row lock on the motion. A ballot is therefore in the count, or the VMS rejects it (#54).
- Anvil is not Fuji. Anvil mines a block for each transaction at once and accepts a log search over any range of blocks. The public Fuji RPC limits a log search to 100 blocks. A Fuji block also becomes final only some seconds after it appears. After a lost receipt, the VMS now finds the anchor transaction by a binary search over the blocks (#290). It returns that transaction only after its block is final (#283).
- Paranoia level 2 blocks more attacks (#363). It also rejects plain English. CRS rule 942131 rejected the motion description "This is not a test vote". Rules for each field now remove the level 2 rules only from the fields of ordinary text (#378, #379).
- nginx merges `//` and resolves `/./` before it forwards a path. ModSecurity reads the path without that step. In a review, an SQL-like password sent to `/api/core//auth/login` missed its exclusion and went into the audit log. A space or a tab before `;` in a JSON `Content-Type` had the same effect. Each route exclusion now reads the normalized path. Each JSON exclusion accepts that space or tab (#130).
- On the school computers, a rootless Docker daemon cannot publish a port below 1024. The school login rewrites the Docker config and adds a registry mirror of the school. Image pulls through that mirror timed out. I removed the mirror from the config. The network share `sgoinfre` rejects the uid of the Vault container. #356 let the env files set the ports and named a local disk for the clone in the README.

### Eduardo

Project manager, and the infrastructure that holds the parts together: the first skeleton of the services, the safe for secrets, the logs, the limits on sign-in, the mail service, the operator account and the demo data, the legal and operational documents, the deletion of a building, and the automatic flow test suite.

**Challenges.**
- Four people built four parts of one product while the plan kept changing. The scope and the priorities were set, the work was split into epics with owners, dated milestones and a clear "done" for each, and the design documents recorded the team's decisions with the reasons behind them. Meetings were organised, and regular summaries said what is built, what is missing against the modules we claim, and who owns each gap. Open risks and blockers were listed with an owner for each. Every change of plan was written down with its reason, so nobody had to guess.
- A build must give the same result for everyone. The first skeleton came with health checks, issue and pull request templates and automatic checks. Later every tool and image was fixed to an exact version, so a new version cannot break the project overnight.
- Every password and key had to stay out of the project's files. A safe (Vault) hands each secret to its service when it starts. The hard part was timing: a service that starts before it receives its secrets simply fails. The start order is now explicit, so a system that starts from nothing comes up, a rotated secret reaches the services that use it, and a database must be really ready, not only look ready, before a service uses it.
- Sign-in and sign-up need protection against guessing. nginx limits how often one address can try. The app sends all its forms through shared web addresses, so the limit had to recognise which action was called, not only which page. A refused person is told so, instead of seeing a form that does nothing.
- We needed to see, and prove, what the system does without hiding a failure. The services write their logs in different shapes, so there is one common format, a search page for errors and seven days of history, with secrets kept out. An automatic test suite follows what a user does, from sign-up to joining a building, on a throw-away copy of the whole system. A log line in the wrong format is kept and marked, not dropped, and a test that cannot fail proves nothing, so each test was also tried against a deliberately broken version.

### Matthias

Core backend: the API and the data model, accounts, sign-in and sessions, organisations, invitations and memberships, motions from draft to result, account export and erasure, and Core's side of every contract with the VMS. Prepared the Core acceptance checks and disposable erasure harness. Oleksandr ran the end-to-end erasure rehearsal on the dev stack (#419).

**Challenges.**
- Core and the VMS agree on many contracts: opening and sealing a vote, ballots, results and receipts, erasure. Each one is checked by fixtures shared by both sides. Core sends its commands through a fenced queue: a worker whose lease has expired cannot complete a command another worker now holds, and closing a vote creates exactly one seal (#142, #147, #148, #264, #268, #347).
- GDPR meant deciding what an erasure removes and what must stay: Core cleans up the account at once. When erasure delivery is enabled, the VMS drops the account's roster link later. The unit's ballot and the pseudonymous history remain. The export includes the ballots held by the VMS, and the erasure notice is sent only after the erasure is committed. Added regression tests that verify passwords and email addresses stay out of Core's auth and erasure logs (#80, #96, #222, #279, #358).
- Sessions use short access tokens and single-use refresh tokens. A refresh token used twice may have been stolen, so its whole chain of sessions ends; two requests at once cannot both win, and expired sessions are cleaned up without blocking an erasure (#62, #74).
- The rest of the product's rules live in Core and are tested against a real database: who belongs to which building and when (#143), who may claim an invitation (#424), and when a motion may be published, opened and sealed (#251, #315).

---

## Troubleshooting

**Containers start but a service is unreachable**
```bash
make logs-core      # check core backend logs
make logs-vms       # check VMS logs
make logs-nginx     # check routing logs
```

**A plain nginx 403 or 400 page**
A request that returns the nginx `403 Forbidden` page instead of a JSON error
met a ModSecurity rule. A plain `400 Bad Request` page comes from the same
module. Rules 200002, 200003 and 200007 of the upstream `modsecurity.conf`
reject a request body that does not parse or that holds too many arguments.
The audit record names the rule:

```bash
docker logs agora-nginx-1 | grep ruleId
```

`make logs-nginx` follows the log and does not exit, so do not pipe it into `grep`.

The "WAF blocks" search of Kibana (https://localhost:5601) lists the
requests that the WAF rejected, with the status, the path and the rule ids in
`log.message`. In Discover, choose Open, then "WAF blocks". To see one, send
a request that level 2 rejects:

```bash
curl --cacert infra/certs/cert.pem 'https://localhost:8443/?q=0x41414141'
```

The view then shows `WAF 403 GET / 942450,949110`.

Add a narrow exclusion for a legitimate request to
`infra/nginx/modsec/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf`.
The Server Action rule in that file is the example.

A valid password, token or session cookie can match a CRS rule. ModSecurity
3.0.14 cannot redact a matched value. Without an exclusion, the audit record
on stdout holds the credential. Rules 1000 to 1003 in that file remove the
credential fields and the raw body from the CRS rules on their routes. Rule
1004 removes the `session` cookie, Kibana's `sid` cookie and the whole
`Cookie` header on every route.

Kibana and the app both run on `localhost`. A browser does not keep cookies
apart by port. After a Kibana login, each request to the app carries `sid`.
Its value is a Kibana credential. The app must not read a cookie named `sid`,
because CRS does not inspect it. The leak checks of `waf-smoke.sh` also send a
made-up `sid`.

Rule 1006 applies on every path outside `/api/`. It removes `password`,
`passwordConfirmation`, `inviteCode`, `token` and the raw body of a
form-urlencoded post that holds one of them.

Rules 1000 to 1003 and 1006 normalize the path as nginx does, so they match the
path that Core receives. Rules 1001 to 1003 also accept a space or a tab before
the `;` of `application/json`, as Core does.

The WAF blocks at paranoia level 2 of CRS (`infra/nginx/modsec/main.conf`).
Level 2 adds rules that match more attacks. Some of them also match ordinary
text. Rules 1010 to 1012 and 1020 to 1026 in the exclusion file fit level 2
to the app:

- Rule 1010 removes 950100 on every route. With it, each 5xx page of nginx
  arrived without a body.
- Rule 1011 removes four response rules for PHP, IIS and Ruby on every route.
  The stack runs only Node. Rule 953101 also matches English, such as "The
  function".
- Rule 1012 rejects a method outside the list of CRS with 403. Rule 911100
  of CRS compares only a substring and lets `OST` pass.
- Rule 1020 applies to the title and the description of a motion draft. Rule
  1021 applies to the reason of a rejected organization request. Rule 1022
  applies to the reason of a cancelled motion. Each of them removes every level
  2 rule of CRS from its fields. It also removes 933160 and 932235, two level 1
  rules that match ordinary text. Other level 1 rules still inspect these
  fields.
- Rules 1023 to 1026 remove the same rules as 1020 to 1022. Rule 1023 applies
  to the first and the last name of the account. Rule 1024 applies to the
  number and the name of a new unit. Rule 1025 applies to the name and the
  address of the building. Rule 1026 applies to the name and the address of an
  organization request. Next runs a Server Action on any page, so rule 1026
  applies on every page outside `/api/`.

A new field of ordinary text that gets 403 needs a rule like 1020, with the
text and the rule id of its audit record. A new level 1 match on ordinary text
needs its id in rules 1020 to 1026.

Both nginx confs send `Referrer-Policy: strict-origin`. The browser then
sends only the origin in `Referer`, not the path or the query of the page.

A new credential field in Core, in a Server Action or in a form post needs an
exclusion there before it merges. `infra/nginx/waf-smoke.sh` proves the
exclusions. `make test-smoke` runs it as checks 14 and 15. `make test-smoke-prod`
runs its leak check as check 10.

The `methods` mode of the script sends PATCH, PUT and DELETE through the WAF
and checks that the WAF rejects PROPFIND. `make test-smoke` runs it as
check 16, and `make test-smoke-prod` runs it as check 11.

The `paranoia` mode sends `?q=0x41414141` and checks that level 2 rejects it
with 942450: check 12, and check 8 in prod. Check 13, and check 9 in prod,
compare `Referrer-Policy` with `strict-origin`.

The `flows` mode sends each request of the browser flows without a session:
the public pages and their chunks, the app pages, the BFF, the 13 Server
Actions, the superuser PATCH and one RSC request. The WAF must not reject
them. The mode also sends the path forms of rules 1020 to 1025, such as `//`
or a final slash. A script tag gets 403 in each field of rules 1020 to 1022,
in the building address and in the organization request address. The sample
in `orgId`, a field outside the rules, also gets 403. `make test-smoke` runs
it as check 17.

`flows` also sends two GET requests with a made-up Kibana `sid`. The WAF
must pass the request with `sid` alone. A similar seal in a second cookie must
get 403. The control fails when a CRS update no longer matches the seal.

`make test-waf-standalone` is the first check after an edit of a rule or of an
nginx conf. It does not need the stack. For each of the two confs, the target
builds the nginx image, runs `nginx -t` and starts nginx alone. The
`standalone` mode of the script then sends the `paranoia` request and the leak
checks that do not need Next. It also sends the two rejected methods, the path
forms and the script tags of rules 1020 to 1026, and the two `sid` requests.
nginx returns 502 for a request that the WAF passes, because it does not have
an upstream.

A run that fails after the start keeps its container,
`agora-waf-standalone-dev` or `agora-waf-standalone-prod`, with the audit
records. The next run removes it. `make test-smoke` still runs each check of
the script.

**A `429 Too Many Requests` on login or register**

nginx limits Server Action calls (POSTs with a `Next-Action` header, such as login and register) per client IP, twice. First, all actions of one IP share one budget (the `actions` zone): 31 calls at once pass, then one more every second. Second, each action has its own budget per IP (the `auth` zone): 10 calls at once pass, then one more every 6 seconds. The shared budget is checked first, so a flood of made-up action ids is refused before it can push the login count out of the `auth` zone. A refused call shows "The request didn't go through…". The limit follows the action, not the path, because Next runs an action on whatever path it is posted to. Pages, assets and POSTs without that header are never limited, and the dev-only `/api/core/` routes are not limited either. Locally every client shares one IP (Docker's gateway), so a test that logs in more than 10 times in a row, or makes more than 31 action calls in a burst across all browsers, hits the limit: reuse one session or wait a minute. Refusals appear as `429` lines in `make logs-nginx`. The rules are the `actions` and `auth` zones in `infra/nginx/nginx.conf` and `nginx.prod.conf`. `infra/nginx/rate-limit-smoke.sh` proves it: `make test-rate-limit` runs it on dev (also part of `make test`), and `make test-smoke-prod` runs it as its last check (14). It uses up the limit for a minute, so it is not part of `make test-smoke`.

**Core migration reports that the database is not empty (`P3005`)**

This can occur only with a disposable Core volume initialized by the earlier
raw-SQL preview. Remove that Core volume before starting the Prisma-managed
baseline. The VMS volume is not removed.

```bash
make clean
docker volume rm agora_core-db-data
make dev-detach
```

Do not remove the volume if its data must be retained; create a reviewed
baseline migration instead.

**A missing unseal key or an unfinished setup**

`make dev` stops with "Missing or empty unseal key" when `infra/vault/unseal.key`
does not exist or is empty. Initialize Vault:

```bash
make vault-init
make dev-detach
```

`make dev` stops with "The dev Vault setup did not finish" when a setup stopped
before its end. `make vault-init` stops with the same instruction when Vault is
initialized but the key or the marker is missing. `make vault-reset` deletes
the data of the dev Vault. The databases keep their data. Reset the dev Vault,
then initialize it again:

```bash
make vault-reset
make vault-init
```

A key file from an old volume does not unseal a new volume, for example after
a move of the data root. `make dev` then stops with "Vault is not initialized".
Run `make vault-init`. The target finds the new volume uninitialized and
initializes it.

**A sealed prod Vault after a restart**

Every restart seals Vault. Unseal it with the stored key:

```bash
make vault-unseal-prod
```

**Port conflicts**
Check what's using a port:
```bash
sudo lsof -i :81
sudo lsof -i :8443
sudo lsof -i :5433
sudo lsof -i :5434
```
For port 81, set `NGINX_HTTP_PORT` in `.env.dev`. For another port, update
it in `docker-compose.dev.yml`.

**Full reset**
```bash
make fclean   # removes dev containers and volumes, Agora images
make vault-init
make dev
```

**Nuclear option (clears all Docker data system-wide)**
```bash
make prune-all
```
