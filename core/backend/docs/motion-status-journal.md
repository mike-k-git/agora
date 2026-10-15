# Motion status journal — #170

## Agreement and ownership

Core implementation is under `core/backend/**`; the explicitly scoped RFC I1
amendment records the agreement on #170:

- [Core publication direction](https://github.com/mike-k-git/agora/issues/170#issuecomment-6112046305).
- [Eduardo's revised cancellation/deletion rules](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172070911).
- [Mikhail's agreement and provider clarification](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172469890).

The earlier executable candidate has been promoted into the actual migration
`20261015100000_add_motion_status_journal`. There is no second candidate SQL
definition, runtime flag or operator bypass. Application/publication registration
and delivery activation remain separate slices.

## Storage and recording

`motion_status_transitions` contains a BIGINT generated sequence primary key,
motion UUID, previous/new `motion_status` values, nullable actor UUID and required
database-clock TIMESTAMPTZ(6). Motion and actor FKs use NO ACTION on delete/update.
The index `(motion_id, id)` orders evidence deterministically per motion. IDs can
have rollback gaps and are not counts, cross-motion commit order or safe
JavaScript numbers. Future DTOs must deliberately serialize them if exposed.

The database records actual status UPDATEs using `IS DISTINCT FROM`. Creation,
same-status updates, unmatched UPDATEs and cancellation-metadata-only writes
create no journal entry. Nullable enum columns preserve actual unknown legacy
values; migration does not globally tighten or repair the original motion data.
Recorded transitions do not constitute a complete lifecycle-transition whitelist.

A BEFORE trigger samples `clock_timestamp()` after the motion row lock is granted
and sets `updated_at`. An AFTER trigger records actual old/new status and that
exact timestamp. A failed INSERT rolls back the caller's transaction. The stamp
is transition execution time, not commit time. Sequence IDs order tied timestamps
and remain ordered if the wall clock changes; exact historical commit visibility
is not represented by these timestamps.

UPDATE and DELETE on journal rows are rejected with SQLSTATE 55000. This follows
existing Core history protections; it does not establish tamper-proof evidence
against a database owner, disabled triggers, TRUNCATE or fabricated direct INSERTs.
Core runtime-role hardening remains a separately owned infrastructure boundary.

## Attribution and the delivery fence

`withMotionStatusActor` supplies a UUID or explicit NULL around one operation on
an existing transaction. It validates syntax, sets transaction-local context,
restores nested/sequential context and preserves the original SQL failure when
an aborted transaction prevents restoration. Callers must serialize operations on
that transaction and propagate SQL failures for rollback.

The context is not authentication. Future human-driven callers must derive the
actor from authentication and complete accepted authority/lifecycle checks before
changing state. No request body may supply attribution. Normal account erasure
retains the user ID and leaves journal rows unchanged; personal fields are not
copied into the journal.

The current OPEN result writer explicitly supplies NULL in its fenced
`onApplied` callback. It retains motion-before-command lock order. Only after the
current lease fence succeeds can the status UPDATE and trigger run. Observation,
receipt, command completion, motion status and journal remain one transaction.
Journal failure rolls them all back. No database/lifecycle lock spans HTTP.

A claim, dispatch, response or requeue is not itself a status transition. Retry,
operator/conflict outcome, stale completion, exact replay and durable cancel
intent suppressing late promotion create no entry unless status actually changes.
Missing actor context also means NULL for compatibility with old worker-only
writers during rollout; future human writers must use explicit attribution.

## Cancellation request versus completion

The October 14 agreement supersedes the earlier same-status-transaction condition.
Each of `cancel_reason`, `cancelled_at`, `cancelled_by_user_id` may independently
change from NULL to a value once while the motion remains PUBLISHED or OPEN.
Once non-NULL it cannot be replaced or cleared. Unchanged values remain allowed.
New motion INSERTs cannot pre-populate cancellation metadata.

The eventual worker transition to CANCELLED_BY_ADMIN is journaled separately
with a NULL actor and preserves request metadata. If no Core request is known,
fields stay NULL; after cancellation they cannot be backfilled. An admin-cancelled
motion cannot leave that status and become eligible for metadata writes again.
Legacy known/partial metadata is retained as stored, without a global CHECK that
would reject or normalize old data. Workers never fill missing request fields.

`cancelled_at` is the admin request time, not delivery time. Existing request
fixtures now write it using `clock_timestamp()` alongside reason/actor and the
durable CANCEL intent. There is not yet a production Core cancellation-request
handler/dispatcher: the future cancellation slice must write request time in its
bounded authorized transaction. This journal does not introduce one.

## Draft deletion and history

The database permits DELETE only when status is exactly DRAFT. IN_PROGRESS,
published/open/terminal and unknown-NULL motions cannot be deleted even if they
have no journal history. A status change cannot return to DRAFT, preventing
post-draft history from becoming attached to a newly editable/deletable row.
Unknown legacy statuses are not silently converted into editable drafts.

New snapshots, roster units/authorizations, commands, journal rows and created-
by-motion clause references cannot attach to a known DRAFT. Existing restrictive
FKs remain. The guard takes a parent key-share lock before checking status and
rejects a missing parent, preventing a concurrent identity replacement from
substituting a draft between the status check and FK enforcement. Normal freeze
and completion already hold their motion lock; key-share permits other ordinary
lifecycle updates. Legacy invalid draft/history combinations are not repaired by the
migration: their history prevents deletion, and new history extension is rejected.
This is evidence of an invariant violation, not a reason to cascade history away.

Attachments are outside this slice, as agreed. No draft-delete endpoint is added.
A later draft-only-data feature must remove exclusive database data in the same
delete transaction and remove stored files only after commit, checking sharing
before deleting an attachment. Full published-content protection belongs to #168.

## Legacy and publication integration

Migration writes no journal rows and preserves motions, snapshots, commands,
receipts and cancellation metadata. A legacy PUBLISHED motion may still freeze
without publication evidence and later gain its first PUBLISHED -> OPEN row.
That row does not establish publication time or earlier history.

Historical reads use recorded transitions and deterministic order, leaving
pre-evidence history unknown rather than extrapolating the first old status into
an arbitrary past. The acceptance queries keep PostgreSQL timestamp precision.

The future publisher uses its authenticated DRAFT -> PUBLISHED row as canonical
evidence for publishedAt and notice links. #168 will add publication uniqueness,
same-motion notice constraints, post-lock future-window validation, atomic fanout,
replay behavior and public metadata. There is no separate publication table.

## Rollout and compatibility

The transactional migration acquires its complete lock set with bounded NOWAIT
retries, retaining no partial lock set while waiting. Timeout aborts the migration;
repair contention and retry. If Prisma records a failed migration, first mark
this named migration rolled back under the existing deployment procedure.

Apply the migration before the new client/runtime code: the new Prisma model
requires the table. Old worker-only code remains compatible with the journal and
NULL actor default. Coordinate rollout of any external SQL/tooling that deletes
non-drafts, writes history on drafts, returns to DRAFT or overwrites cancellation
metadata; such operations are now refused. No automatic data repair is supplied.
Before rollout, inventory legacy invariant violations using aggregate counts,
without dumping account identities, governance text or payloads into logs.

If #167 or #159 lands in another order, reconcile schema inventory and test cleanup
against the actual merged migrations; keep recovery fences and visibility tests.
Recovery requeue changes a command, not motion status, so it does not add a
motion journal row. Its audit is a different evidence source and stays separate.

## Verification

`tests/database/motion-status-journal.test.ts` installs the actual migrations in
uniquely named disposable databases. Upgrade cases seed data before this
migration; no parallel candidate SQL is tested. PostgreSQL test credentials need
CREATE DATABASE, as existing Core migration tests do. URLs must name a `_test` DB.

Acceptance includes atomic completion/journal rollback, no-op/replay/fencing,
actors/erasure/context reuse, ordered historical reads, legacy preservation and
freeze, bounded migration contention/DDL rollback, all-state deletion refusal,
draft-history rejection, cancellation write-once/concurrency and unknown metadata.

Existing delivery/persistence/fencing cleanup removes history only inside atomic
disposable fixture cleanup, restoring protections if any statement fails. The
live erasure harness retains database rows for inspection.

Run focused journal and OPEN delivery cases first, then Core unit/database suites,
Prisma validation/migration drift, typecheck/build and final scope review. Existing
`make test-core` invokes `make test-core-db`; no shared test target change is needed.

Verified locally for this implementation:

- All 25 focused real-PostgreSQL journal cases passed, including parent-identity
  replacement during a lock wait.
- `make test-core` passed 191 unit/API cases and its nested database suite.
- After the final locking regression, `make test-core-db` passed all 132 database
  cases against a fresh database and the actual 11 migrations.
- The Make targets used an isolated Core-tools/temporary Compose override, not
  an active application deployment. No tracked Compose/Makefile change was needed.
- Prisma validation, migration deployment/drift, production/test typecheck and
  production build passed. A second deployment reported no pending migration.
- Full-stack smoke, VMS suites and live erasure acceptance were not rerun for
  this Core persistence-only slice. Existing shared-fixture consumer cases are
  included in the passing Core API suite; provider wire behavior is unchanged.
