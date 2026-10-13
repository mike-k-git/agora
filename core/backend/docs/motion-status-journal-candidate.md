# Motion status journal candidate — #170

## Status and scope

This is an executable acceptance candidate, not an approved rollout or a Prisma
migration. The SQL lives under `tests/helpers/`, outside migration discovery.
The acceptance suite installs the current migrations and then this candidate in
fresh disposable PostgreSQL databases. Production schema, status writers,
runtime registration and the RFC remain unchanged.

Implementation ownership is `core/backend/**`. Shared RFC changes require the
recorded owner agreement. References:

- [#170](https://github.com/mike-k-git/agora/issues/170): journal requirements.
- [Eduardo's conditional I1 agreement](https://github.com/mike-k-git/agora/issues/170#issuecomment-6143320558).
- [Core's actor confirmation and remaining questions](https://github.com/mike-k-git/agora/issues/170#issuecomment-6144949653).
- [Core's publication integration direction](https://github.com/mike-k-git/agora/issues/170#issuecomment-6112046305).
- [#168](https://github.com/mike-k-git/agora/issues/168) and
  [#169](https://github.com/mike-k-git/agora/pull/169): later publication/fanout.

## Implemented mechanics

`motion_status_transitions` records:

| Column | Candidate representation |
| --- | --- |
| `id` | Database-generated BIGINT identity primary key |
| `motion_id` | Required UUID FK to `motions(id)`, NO ACTION |
| `previous_status` | Nullable existing `motion_status` enum |
| `new_status` | Nullable existing `motion_status` enum |
| `actor_user_id` | Nullable UUID FK to `users(id)`, NO ACTION |
| `changed_at` | Required database-generated TIMESTAMPTZ(6) |

The index `(motion_id, id)` gives deterministic per-motion event order. IDs can
have gaps after rollback; their numeric value is not a transition count, a
cross-motion commit order or a JavaScript-safe number.

The candidate records actual UPDATEs with `OLD.status IS DISTINCT FROM
NEW.status`. It does not record creation, same-status updates, metadata-only
updates or unmatched UPDATEs. Nullable statuses mirror the existing schema;
the journal introduces no new lifecycle-transition whitelist or global NOT NULL
repair policy. A NULL value is preserved as unknown, not rewritten as DRAFT.

A BEFORE trigger samples `clock_timestamp()` after the row lock is granted and
sets `motions.updated_at`. An AFTER trigger inserts the actual old/new status
and that exact timestamp. Both run inside the caller's transaction. Failed
insertion rolls back the complete transaction. The time is transition execution
time, not commit time; tied timestamps are ordered by ID. Clock adjustments do
not change ID order, and the journal cannot promise wall-clock commit history.

UPDATE and DELETE on the journal raise `55000`, following existing Core history
tables. NO ACTION FKs preserve actor and motion identity. This is not a claim
of tamper-proof storage against the database owner, disabled triggers, direct
fabricated INSERTs or TRUNCATE; runtime-role hardening is a separate boundary.

## Attribution

`withMotionStatusActor` sets transaction-local `agora.motion_status_actor` around
one serialized operation and restores its prior value. NULL explicitly means a
worker. An absent/empty setting also records NULL, allowing current worker-only
writers to run unchanged during the candidate's compatibility tests. This is
not a generic permission for future human-driven operations to omit attribution.

The helper validates UUID syntax, but does not authenticate, authorize or check
active-account state. Future human-driven writers must derive the actor from
authentication and perform the accepted authority/lifecycle locking before the
transition. Attribution must not come from an HTTP body.

Operations on a shared transaction must not run concurrently while actor context
is set. Nested, sequential context is restored. SQL errors must propagate to the
outer transaction for rollback; restoration must not hide the original error.
No runtime code currently imports the helper.

Normal D11 erasure retains the user row/id, clears personal fields and sets
`anonymized_at`. It leaves journal attribution unchanged. Journal rows store no
names, emails, cancellation reasons, payloads or raw provider responses.

## Existing delivery boundary

The candidate is tested against the unmodified `delivery-repository.ts`:

1. Lock motion, then command, in the existing bounded transaction.
2. Classify the provider result.
3. Observe the attempt and apply the current command lease fence.
4. Only the fenced `onApplied` callback may update the motion.
5. The UPDATE's trigger writes the journal in that same transaction.

Claiming a lease, dispatching HTTP, recording an observation, requeueing a
command or receiving a successful response is not itself a motion transition.
Stale completion, replay, retry and cancel-intent suppression create no journal
row unless the motion actually changes. Journal insertion failure must also roll
back receipt, command completion and attempt observation.

## Legacy history and publication

Installing the candidate leaves the journal empty and preserves existing data.
A legacy PUBLISHED motion may freeze and later gain a PUBLISHED → OPEN row.
That row does not establish its publication time or earlier lifecycle.

Historical reads select recorded transitions by time and deterministic ID, with
an explicit unknown result before recorded evidence. They do not extrapolate a
first row's previous status arbitrarily into an unknown past.

The future publication operation can use its DRAFT → PUBLISHED row's identity
and timestamp for `publishedAt` and notification references. Publication
uniqueness, same-motion notice links, post-lock future-window validation,
fanout, replay, published-content protection and public DTOs remain #168 work.
No separate publication table or synthetic evidence is introduced here.

## Unresolved enforcement gates

The following are not implemented by the candidate:

1. **Unknown cancellation metadata.** The accepted cancelled OPEN response
   requires reconciliation but supplies no reason, human actor or historical
   cancellation time. Core proposes retaining unknown values as NULL permanently
   and recording the worker observation. Eduardo/Mikhail must confirm or adjust.
2. **Legacy pre-transition metadata.** Preserve and freeze existing known
   values without fabricating missing ones. Agree how partial legacy fields fit
   write-once enforcement before introducing INSERT/UPDATE guards.
3. **Durable cancellation intent.** The existing race test writes reason/actor
   while PUBLISHED. Preserve command-based late-promotion suppression; align
   metadata assertions with the agreed final-transition rule. This candidate does
   not change that test or invent cancellation-intent payload storage.
4. **Draft deletion.** Confirm the unpublished, unreferenced-DRAFT qualification.
   Incoming clause/snapshot/command FKs already exist. A journal FK additionally
   prevents deletion of referenced motions, but does not protect a legacy
   published motion with no journal row. Decide the motion DELETE guard's scope.
5. **RFC amendment.** Finalize the closed lifecycle-field list and exceptions
   with the owners. The candidate does not assert that I1 is fully enforced.

## Promotion to implementation

After agreement, use a focused #170 migration and Prisma model, not an alternate
runtime flag or an operator bypass. Promote the proven SQL mechanics, add the
agreed cancellation/deletion guards, and update the exact schema inventory.
The candidate SQL/tests must then be replaced by acceptance of the actual
migration so two competing schema definitions are not maintained.

Update production worker operations to explicitly use NULL attribution and
verify integration with the final migration. Future publisher operations supply
an authenticated actor. Preserve existing lock order, fences, cancellation
ordering and all provider request/response behavior.

Audit fixture cleanup in `open-delivery`, `outbox-fencing`, motion persistence
and, if merged, #167 recovery tests. Delete journal rows before motions only
inside disposable test cleanup, restoring disabled protections atomically.
Upgrade tests must seed legacy rows before the migration, not imitate an upgrade
with post-migration INSERTs. The live erasure harness retains rows for inspection.

Verification after promotion: focused journal/upgrade/delivery tests, Prisma
validation, typecheck/build, Core unit/database suites, migration drift and final
ownership review. `make test-core` already invokes `make test-core-db`.

## Running candidate acceptance

With dependencies/generated Prisma client available and an isolated PostgreSQL
test URL whose database name ends in `_test`:

```sh
TEST_DATABASE_URL=postgresql://.../agora_core_test pnpm exec tsx --test --test-concurrency=1 tests/database/motion-status-journal-candidate.test.ts
```

The test role needs CREATE DATABASE, as existing Core upgrade tests do. Each
case creates a uniquely named disposable database, applies current migrations,
and drops only that database after closing its clients. No production history
triggers are disabled. The suite runs automatically under the existing
`test:db` glob; no shared Makefile or Compose edit is needed.

## Verification snapshot — 2026-10-13

On isolated PostgreSQL 18 with the current main migrations:

- All 18 journal candidate cases pass, including real fenced completion,
  insert-failure rollback, competing completions, stale ownership, retry/replay,
  post-lock timestamps, actual account erasure and legacy installation.
- `pnpm test`: 191 passed.
- `pnpm test:db`: all 125 passed, including the 18 candidate cases.
- The initial run exposed a D11 migration test comparing the database fallback
  timestamp to the host clock. A clock probe observed a 1 ms difference. The
  test now brackets migration with PostgreSQL timestamps at the same millisecond
  precision, preserving both bounds without assuming clock synchronization.
  All four D11 migration cases pass separately and in the full database suite.
- Prisma validation, current migration deployment/drift, typecheck and build pass.

Local package scripts were used rather than the Compose-backed `make` wrappers.
Full-stack smoke, VMS suites and the live erasure harness were not run. This
verification does not approve deployment or resolve the enforcement gates above.
