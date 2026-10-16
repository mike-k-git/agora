# Contributing

## Getting started

**Prerequisites:** Docker, Docker Compose and jq installed. Node.js 24 and
pnpm 10 are required only when running Core tooling outside containers.

```bash
git clone --recurse-submodules <repo-url> agora
cd agora
cp .env.example .env.dev    # fill in any required values
make hooks
make init                   # keys, certificate and Vault; safe to run again
make dev-detach
```

```bash
# if already cloned without submodules
git submodule update --init --recursive   # forge-std, for the Foundry suite
```

> Note: Git hooks live in `.git/hooks`, which is local to each clone and never
> checked in. `make hooks` points git at the versioned `.githooks` directory
> instead, by setting `core.hooksPath`. Run it once per clone.

Services:

- Core API: <https://localhost:8443/api/core/health>
- VMS API: <https://localhost:8443/api/vms/health>
- Frontend: <https://localhost:8443>
- Core database: localhost:5434
- VMS database: localhost:5433

Core migrations are committed Prisma migrations and run before the Core
backend starts. Reapply pending Core migrations manually with:

```bash
make migrate-core
```

VMS migrations are committed Alembic migrations, and the `vms-migrate` compose
service runs them before `vms` starts. Run pending VMS migrations against the
development database with:

```bash
make migrate-vms
```

To open a psql session:

```bash
make psql-core
```

---

## Branching

Branch off `main`. Name your branch `<type>/<short-description>`:

```
feat/ballot-submission
fix/roster-freeze-null-valid-to
chore/ci-health-check
docs/voting-engine-readme
refactor/ballot-event-query
```

Types mirror commit prefixes (see below). Keep the description lowercase and hyphenated. One topic per branch – if you find yourself writing "and" in the branch name, split it.

---

## Commits

We follow [Conventional Commits](https://www.conventionalcommits.org/).

```
<type>(<scope>): <short summary>

[optional body]

[optional footer]
```

### Types

| Prefix     | When to use                                     |
| ------------| -------------------------------------------------|
| `feat`     | A new feature or capability                     |
| `fix`      | A bug fix                                       |
| `refactor` | Code change that is neither a feature nor a fix |
| `test`     | Adding or updating tests                        |
| `chore`    | Build config, dependencies, tooling, CI         |
| `docs`     | Documentation only                              |
| `perf`     | Performance improvement                         |
| `revert`   | Reverting a previous commit                     |

### Scope

The scope names the part of the codebase changed. Keep it short: `voting`, `roster`, `ballot`, `auth`, `crud`, `frontend`, `db`, `ci`, `docker`.

### Summary line

- Present tense, imperative mood: "add ballot submission endpoint" not "added" or "adds"
- No capital letter, no period
- 72 characters max
- Enough context to understand the change without reading the diff

### Body

Use the body when the *why* is not obvious from the summary. Explain the reasoning, not the mechanics – the diff already shows what changed.

### Examples

```
feat(voting): add ballot submission endpoint

Accepts choice + unit_id, generates salt server-side, appends
to ballot_event. Returns receipt stub (salt + leaf preimage).
Full path distribution happens at seal time.
```

```
fix(roster): use valid_to IS NULL for current ownership query

Temporal filter was excluding current owners because nullable
valid_to was matched against < now() instead of IS NULL OR > now().
```

```
chore(ci): add health check step to GitHub Actions workflow
```

```
refactor(db): rename ballot table to ballot_event

Enforces append-only semantics at the schema level. No logic change.
```

---

## Pull requests

### Before opening

- Branch is up to date with `main` (`git rebase main`)
- `docker compose up --build` starts cleanly
- No commented-out code, debug statements, or `TODO` left without a tracking issue

### PR description

Include:

- **What** – one paragraph on what the PR does
- **Why** – why this approach, especially if the decision wasn't obvious
- **How to test** – concrete steps for the reviewer to verify the change manually if needed

Keep PRs small and focused. A PR that touches the voting engine, the auth layer, and the frontend all at once is three PRs. Smaller PRs get reviewed faster and merged cleaner.

### Review

At least one team member must approve before merge. The reviewer's job is to check correctness, not style – style is enforced by linters. Reviewers should look for:

- Logic errors and edge cases
- Violations of invariants in RFC.md
- Missing error handling
- Schema changes that weren't discussed

As author, do not merge your own PR without a review unless it is a trivial fix (typo, config value) and the team has agreed.

### Merge

Merge with `--no-ff` into `main` (no squash). Individual commits from all authors must be preserved – evaluators verify work distribution by reading commit history. Squashing would erase that evidence.

Delete the branch after merge.

---

## Code style

### Python / VMS

- Formatter: `black`
- Linter: `ruff`
- Type hints on all function signatures – no bare `Any` without a comment explaining why
- All VMS database access goes through `AsyncSession` – no sync SQLAlchemy calls (see RFC.md I14)
- Temporal queries (`valid_from / valid_to`) must use the shared utility function – never write the filter inline (see RFC.md I15)

### TypeScript / Core and React

- Formatter: `prettier`
- Linter: `eslint`
- Prefer explicit types over inference for function return types and component props
- No `any`

### General

- No business logic in migration files – migrations are schema only
- Core schema changes update both `schema.prisma` and a reviewed Prisma migration
- VMS schema changes remain in Alembic
- No raw SQL strings in application code unless the persistence framework cannot express the query (document why with a comment)
- Every new endpoint needs at least one happy-path test and one error-path test before the PR merges

---

## Questions and blockers

Use the team's Slack channel for quick questions. If a discussion is about a design decision that should be recorded, open a GitHub Issue so the outcome can be referenced in a PR description or in RFC.md.
