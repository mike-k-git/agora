# Inactive SEAL receipt-constraint preparation — #192 / #265 C01

27 October 2026. Based on #264 `13997c6` and its canonical #251/#252/#253
prerequisites. Separate from diagnostic PR #271; no client/diagnostic dependency
is required to widen storage. Selected by
[Eduardo's C01 decision](https://github.com/mike-k-git/agora/pull/265#issuecomment-6416492237).
Core-only migration/tests/documentation; no sender or runtime activation.

## One new migration, one changed constraint

`20261027100000_allow_seal_delivery_receipt/migration.sql` replaces only
`motion_commands_receipt_check` in a transaction. A non-null `provider_tx_hash`
must belong to OPEN or SEAL and contain exactly 64 lowercase hexadecimal
characters. CANCEL remains receipt-less; existing null receipts remain allowed.
The unique `(motion_id, type)` command identity remains in place.

The existing `motion_commands_fixed_receipt` trigger/function is unchanged. First
receipt retention still requires delivered state; an existing receipt cannot be
cleared or replaced, including across blocked/pending requeue and exact replay.
The confirmation constraint/write-once guard stay OPEN-only; a SEAL receipt does
not populate `first_confirmed_at` or `first_confirmation_timely`.

No applied migration, Prisma column/enum, trigger, function, row, journal, notice,
attempt, legacy confirmation or frozen snapshot is rewritten/backfilled. This
permission to store a receipt is not proof of its chain/motion integrity and does
not finalize a motion. Future repository completion still needs matching receipt
validation and native ownership/lifecycle fences in the same transaction.

## Locking, compatibility and rollout review

The artifact uses ACCESS EXCLUSIVE on `motion_commands`; reads/writes to that
table can block during the migration. Constraint validation scans existing rows.
It selects no online/zero-downtime guarantee. Local guards are 3-second lock,
5-second statement and 60-second transaction timeouts, separate from C04's future
HTTP/lease/retry settings. A busy or large table may cause deployment failure;
measure the actual table and schedule/retry through the reviewed deploy procedure,
not an unbounded lock wait or disabled guard.

SQL rollback is not a claim that Prisma's migration ledger has no failed-attempt
entry. Inspect/resolve such an entry through the reviewed #190 operator procedure
before retrying; do not edit a deployed migration/checksum or blindly rerun a
failed deployment. The injected SQL-failure test checks database rollback, not
automatic recovery of Prisma's failed-migration bookkeeping.

Eduardo's independent #251/#272 review confirms the current Compose rollout
removes the old Core backend before `core-migrate`: a migration failure leaves
**Core down** until operator resolution and another successful `up`. Prisma may
show only "current transaction is aborted" and leave the failed ledger row's
`logs` empty, because this artifact opens its own transaction. Inspect the original
cause privately in `docker compose logs core-db`, with the same project, files
and environment as the failed deployment; do not publish raw logs/SQL/credentials.
Only after proving schema/data rollback and fixing the cause, use the configured
equivalent of `docker compose run --rm core-migrate pnpm prisma migrate resolve
--rolled-back 20261027100000_allow_seal_delivery_receipt`, rerun the reviewed
deployment and check backend health. Do not remove the SQL transaction, edit
applied checksums or mark a partially applied migration successful. This records
the independent Linux/WSL2 review; it is not a new failure-path execution here.

The old constraint is valid until the transaction commits. Failure after DDL or
lock timeout rolls it back with all old data/guards intact. Tests use a dedicated
test-only barrier to observe a concurrent writer waiting for the schema commit;
the production artifact has no barrier/fault-controller hook.

Older OPEN-only application code is compatible with the widened constraint and
does not automatically claim SEAL. Apply after the canonical parent migrations,
then independently review/compose the future SEAL claimant/completion; do not
enable it merely because deployment succeeds. This artifact alone also grants no
SEAL recovery/list/inspect/requeue support.

Application rollback can retain the widened schema. Once SEAL receipts exist,
restoring the old OPEN-only constraint would fail validation; do not clear/delete
immutable evidence to make a downgrade succeed. Use a reviewed forward repair or
explicit operator plan. No automatic destructive down migration is supplied.
Applied artifacts and migration-ledger checksums must remain unchanged.

## Test boundaries

Focused tests install the actual old migration set into uniquely named disposable
databases, then apply the exact new artifact. They retain guards and create
publication/frozen setup through the existing domain helpers. Synthetic command
receipts are **storage fixtures**, never provider or end-to-end evidence.

Coverage: fresh validated constraint; canonical hashes, delivered-first/write-once
behavior and command uniqueness; OPEN-only confirmation; populated row/trigger
preservation including unknown legacy receipts and leased attempts; failure after
ALTER and bounded lock failure with clean retry; native observed writer blocking;
and continued refusal of SEAL claims/recovery through OPEN APIs. Static checks
pin the old receipt/confirmation artifacts and exclude trigger/data rewrites.

The ordinary deployed-schema and publication-compatibility DB suites, source/test
types, build, artifact parity and Prisma drift/validation are the relevant broader
checks. Named historical parent evidence is not new execution at this branch.
No VMS/chain/Fuji, browser/BFF, hosted-CI, deployment-host or real-user acceptance
is implied. Slice A still needs fenced claim/dispatch/completion and orchestration;
Slice B still needs validated aggregate persistence and public adapters.

## Fresh retained verification — 27 October 2026

Native Node 24.18.0 / pnpm 10.14.0 and task-owned PostgreSQL 18.6:

- **2/2 focused API/static + 8/8 focused DB** checks; **293/293 API/unit**;
  **315/315 ordinary DB**, then the **same 315/315** under the isolated publication
  compatibility runner. Zero failures, cancellations or skips in the final runs;
  these are two executions of one DB inventory, not 630 distinct cases.
- Source/test types, static publication artifact parity, build, Prisma generation/
  validation, actual fresh `prisma migrate deploy` and Prisma-model schema drift:
  pass. Native commands were used, not the Compose-backed Make wrappers.
- Supplemental actual Prisma populated upgrade: 14 prior migration-ledger records
  (including checksums/timestamps) and all existing data remain byte-identical;
  one new completed record has the exact SQL-artifact checksum; no schema drift.
  This checks successful ledger preservation, not failed-ledger operator resolution.
- Two disposable negative controls fail at intended DB assertions: allowing CANCEL
  receipts; dropping the existing receipt trigger. Mutations restored; source,
  artifact and tests match the retained tree, with final 2/8 focused checks passing.

The first fixture iteration omitted frozen-roster setup for OPEN; it was corrected
to call the existing freeze/enqueue helper, not weaken a guard or migration.
The supplemental fixture also supplied the required command `created_at` after
its first setup failure. No production-SQL fix or applied artifact edit was needed.
Historical-upgrade tests still build their own specific old schemas; not every
nested test database is advertised as newly upgraded. Prisma drift checks do not
replace the native constraint/trigger acceptance above.
