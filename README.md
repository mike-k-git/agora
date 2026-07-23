# Agora

A condo governance and voting platform built for the 42 Transcendence project.

Residents vote on building decisions. Results are cryptographically anchored
on-chain. Bylaws are versioned and append-only. Nobody rewrites history.

Full design decisions and architecture: see `RFC.md` and `PRODUCT_SHAPE.md`.

---

## Prerequisites

- Docker and Docker Compose
- Make
- Git

## First-time setup

```bash
git clone <repo-url> agora
cd agora
cp .env.example .env.dev
# Open .env.dev and fill in the required values
make dev
```

When all containers are up, verify the stack:

```bash
make test-smoke
```

All 6 checks should pass. If anything fails, see Troubleshooting below.

---

## Daily workflow

```bash
make dev          # start everything (attached, shows logs)
make dev-detach   # start everything (background)
make down         # stop without removing containers
make re           # restart without wiping data
make re-hard      # restart and wipe all data (fresh DB)
```

Run all tests:

```bash
make test-smoke   # infrastructure checks (services reachable, DBs connected)
make test-core    # core backend unit/integration tests
make test-vms     # VMS unit/integration tests
```

See all available commands:

```bash
make help
```

---

## Services

| Service | URL (dev) | Description |
|---|---|---|
| Core backend | via NGINX at `/api/core/` | Node/TypeScript REST API |
| VMS | via NGINX at `/api/vms/` | Python/FastAPI voting engine |
| Frontend | http://localhost:5173 | React/TypeScript (Vite) |
| NGINX | http://localhost:81 | Entry point, routes to services |
| Kibana | http://localhost:5601 | Log search and dashboards |
| Elasticsearch | http://localhost:9200 | Log storage (also used by Kibana) |
| Core DB | localhost:5434 | PostgreSQL (Core) |
| VMS DB | localhost:5433 | PostgreSQL (VMS) |
| Blockchain | localhost:8545 | Local Ganache node (dev only) |

---

## Project structure
```
agora/
├── core/
│ ├── backend/ # Node/TS — auth, orgs, units, motions, bylaws
│ └── frontend/ # React/TS — all user-facing pages
├── vms/ # Python/FastAPI — voting engine, Merkle, blockchain
├── infra/
│ ├── nginx/ # NGINX config
│ └── elk/ # Logstash pipeline config
├── docker-compose.base.yml
├── docker-compose.dev.yml
├── docker-compose.prod.yml
├── Makefile
├── RFC.md # Invariants, decisions, schema notes, risks
├── PRODUCT_SHAPE.md # Pages, flows, UX decisions
└── CONTRIBUTING.md # Branch naming, commits, PR rules, code style
```

---

## Team roles

| Name | Role |
|---|---|
| Eduardo | Product Owner, Infrastructure |
| Mikhail | Technical Lead, VMS / Voting Engine |
| Matthias | Core Backend, Auth, User Management |
| Oleksandr | Frontend, Search, Proposals |

---

## Troubleshooting

**Containers start but a service is unreachable**
```bash
make logs-core      # check core backend logs
make logs-vms       # check VMS logs
make logs-nginx     # check routing logs
```

**DB errors on startup**
```bash
# Wipe volumes and start fresh
docker volume rm agora_core-db-data agora_vms-db-data
make dev
```

**Port conflicts**
Check what's using a port:
```bash
sudo lsof -i :81
sudo lsof -i :5432
```
Then update the conflicting port in `docker-compose.dev.yml`.

**Full reset**
```bash
make fclean   # removes Agora containers, images, volumes
make dev
```

**Nuclear option (clears all Docker data system-wide)**
```bash
make prune-all
```
