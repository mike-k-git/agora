# Internal immutable decision aggregate (inactive preparation)

Implements the storage portion of [#276 B01/B04/B05](https://github.com/mike-k-git/agora/pull/276#issuecomment-6466142279).
The owner's reply supersedes the proposal: **any changed signed or unsigned
provider field is a conflict**, not another observation. B03's finality
qualification remains applicable to the verifier, not implemented by this SQL.

## Scope and order

`motion_decision_aggregates` has one primary-keyed row per motion, with restrictive
foreign keys to the motion, frozen snapshot and canonical SEAL command. Insertion
checks that the command belongs to this motion, is SEAL and retains the exact
`anchored_tx` receipt; frozen passing/quorum policy must match. Existing snapshot,
command-identity and receipt immutability protect those bindings afterward.
Command delivery status is not a new admission authority: replay may temporarily
requeue/block a command while its canonical receipt remains retained.

The future writer must obtain an opaque verified capability, lock/recheck its
captured lifecycle/context fence, insert the aggregate, and update status in one
transaction. This slice **does not implement or register that writer**. SQL cannot
establish signer recovery, rebuilt roots/digest, trusted RPC provenance, the full
frozen roster or safe lifecycle admission. Shape/binding checks are defense in
depth, not a `verified: true` boundary. A SEAL 200 alone is not a result.

Every aggregate UPDATE (including a no-op) and DELETE fails with `55000`.
Duplicate INSERT fails with `23505`; an UPSERT that updates also fails. The future
writer must compare **all provider fields**, including signature, preimage version,
unsigned `leaf_count`, exact `sealed_at` and `anchored_tx`, before classifying a
read-only replay. `ON CONFLICT DO NOTHING` is not conflict adjudication. Retain the
first trusted verification observation; a later RPC block/time is not a reason to
rewrite it. Concurrent writers still require lifecycle locking/rechecking.

On an actual status change into a result terminal, the immediate UPDATE trigger
requires this motion's aggregate with the corresponding outcome:

| Outcome | Status |
| --- | --- |
| `passed` | `CLOSED_YES` |
| `failed` | `CLOSED_NO` |
| `no_quorum` | `CANCELLED_NO_QUORUM` |

`no_quorum` never enqueues a CANCEL command. This guard adds no transition graph,
reverse lock on leaving a terminal, INSERT admission rule or deferred status
check. Existing publication guards still apply. Legacy terminal rows receive no
invented result; ordinary/no-op updates remain possible without an aggregate.
Leaving and re-entering a result terminal is a new status change and is checked.

## Representation and privacy

Provider decimal strings and the unsigned ISO timestamp are retained as text,
without numeric/date normalization or microsecond truncation. `leaf_count` uses
bigint with the parser's safe-integer range. The snapshot relation retains the
actual frozen context; retained policy strings and roster root remain explicit.
No provider JSON body, ballot, choice, salt, user identity, RPC URL or credential
is stored. Account erasure does not rewrite aggregate history under B05. This
does not declare linked governance data anonymous or change `DATA_RETENTION.md`'s
synthetic-only deployment gate or the need for a reviewed real-data policy.

Trusted verification evidence retains chain id, contract, writer, block tag,
number/hash/time and verification time. RPC quantities stay canonical hex text
(up to 256 bits), never JavaScript numbers. Fuji requires `finalized`, Anvil
`latest`; trust in those supplied values must come from the verifier, not SQL.
The internal `anchored_tx` is **not a verified public hash/link**. Receipt/Committed
log binding and public adapters remain separate; no link-verification flag is
fabricated here.

## Upgrade and rollback boundary

Only the new additive migration changes SQL. It has bounded lock/statement/
transaction timeouts and one transaction; no old migration, row or journal entry
is rewritten or backfilled. A lock/DDL failure must roll back all new objects.
An old application may coexist while leaving the new table intact, but any old
writer of result-terminal UPDATEs now needs an aggregate; production activation
requires coordinated writer rollout and targeted schema/config owner review.
Do not DROP accepted aggregates as an application rollback strategy.

**Landing prerequisite:** #251's `20261023100000_add_motion_publication` must
land before this migration. Its `motions_publication_content_guard` requires new
motions to start in DRAFT and therefore rejects INSERT directly into a result
terminal (or with NULL status). This migration adds only the terminal UPDATE
guard; it does not independently supply that INSERT protection.

Eduardo's independent Linux/WSL2 rehearsal at `fb1f4a8` held an UPDATE on
`motions` while deploying `20261029100000_add_motion_decision_aggregates`.
Prisma reported only "current transaction is aborted": this is the follow-on
error, not the cause. The migration's own `BEGIN` can also prevent Prisma from
recording the cause in `_prisma_migrations.logs`. Inspect the private PostgreSQL
server log (`docker compose logs core-db`, using the matching Compose files,
project and environment); his original cause was "canceling statement due to
lock timeout". Verify rollback left no aggregate table, function or trigger and
preserved existing schema/data, then release/fix the lock or other failure cause.
Only after verifying rollback, use the same configured migration identity and
Compose context to run:

```sh
docker compose run --rm core-migrate pnpm prisma migrate resolve --rolled-back 20261029100000_add_motion_decision_aggregates
```

Deliberately rerun the reviewed deployment and verify migration status, no drift
and backend health. A plain rerun before ledger resolution stops at `P3009`;
never mark the failed migration applied to bypass the guard. This records his
rehearsal, not a new deployment-host/macOS rehearsal or authorization to migrate
the normal stack.

The branch is stacked on #277's review-only dependency fixture, **not a release
merge target**. No normal-stack migration/deployment/worker activation, public
DTO, VMS change or Fuji execution is part of this preparation.

## Test boundary

`tests/helpers/decision-aggregate.ts` creates clearly synthetic storage evidence;
its hashes/signature/block are not cryptographic/provider acceptance. Existing
post-upgrade terminal fixtures insert aggregates before status updates. Genuine
legacy catalog/cancellation cases remain seeded before upgrade. Close-enqueue's
no-SEAL terminal cases are separately seeded legacy rows rather than fabricating
SEAL evidence or repeatedly replacing one immutable aggregate's outcome.

Database tests cover outcome correspondence, immutable fields, duplicates,
binding/shape rejection, exact timestamp/quantity retention, atomic journal
failure, concurrent uniqueness, legacy compatibility and migration rollback.
These checks do not replace #280 canonical vectors, verifier/provider acceptance,
the future writer's fence/replay tests or the real >=30-minute voter journey.

## 31 October decimal correction

The pending, unmerged aggregate migration now accepts the API four-decimal grammar including leading zeroes and retains policy strings as text instead of varchar(6). Numeric snapshot binding is unchanged; padded zero passing thresholds and out-of-range policies are refused. This edits an unlanded migration, not an applied migration or ledger. A deployed database must never resolve the old checksum by rewriting its ledger. SQL shape checks do not replace the verifier uint64 bound.
