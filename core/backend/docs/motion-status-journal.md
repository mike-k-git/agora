# Motion status journal — #170

## Agreement and ownership

Core implementation is under `core/backend/**`; the explicitly scoped RFC I1
amendment records the agreement on #170:

- [Core publication direction](https://github.com/mike-k-git/agora/issues/170#issuecomment-6112046305).
- [Eduardo's revised cancellation/deletion rules](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172070911).
- [Mikhail's agreement and provider clarification](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172469890).
- [Atomic cancellation request clarification on #177](https://github.com/mike-k-git/agora/pull/177#issuecomment-6190640172).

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

Every future human-driven path must have acceptance comparing its journal actor
with the actual authenticated user, plus a refused/erased-actor case that writes
no transition. The helper's database test alone is not HTTP attribution acceptance.

## Cancellation request versus completion

The October 14 agreement supersedes the earlier same-status-transaction condition.
The October 15 review tightens new requests to one complete triple: `cancel_reason`,
`cancelled_at` and `cancelled_by_user_id` change from all-NULL to all-non-NULL in
one UPDATE while the motion remains PUBLISHED or OPEN. No later change or clearing
is permitted. Unchanged values remain allowed. Existing partial legacy metadata
is preserved and frozen, including its unknown fields; it cannot be completed by
another request. New motion INSERTs cannot pre-populate cancellation metadata.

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

The future SEAL/CANCEL slices must preserve these ordering rules:

1. Under the motion lock, SEAL enqueue checks for a durable CANCEL command and
   must not pass it. Moving to SEAL_IN_PROGRESS in that enqueue transaction makes
   the existing guard reject later cancellation requests before HTTP/chain I/O.
   VMS rejects cancellation once sealing has started (`409 motion is sealing or
   sealed`); discovering that only after writing immutable request metadata is too
   late. Enqueue/dispatch acceptance must cover both sides of this race.
2. The future CANCEL dispatcher finalizes CANCELLED_BY_ADMIN only after VMS
   returns 204, under the current delivery fence. Failures do not establish final
   cancellation. This is distinct from the existing accepted cancelled-OPEN
   reconciliation, which already observes a provider cancellation.
3. In the normal Core-owned path, a motion with no frozen snapshot or OPEN command
   is not yet known to VMS. Cancel it locally under the motion lock in the admin
   request transaction: write the complete request triple, then change status,
   journaled with the admin actor. Freeze then rejects it and no OPEN is enqueued.
   Do not send a needless CANCEL that would get 404. A 404 or an ambiguous OPEN
   response is not a substitute for proving that this never-frozen path applies.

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

#168 must also enforce that new application motions start in DRAFT, closing the
current direct PUBLISHED-INSERT bypass without imposing publication evidence on
legacy rows. Its migration/fixtures must distinguish genuine pre-migration legacy
data from new writes; this slice keeps existing direct-insert fixtures compatible.
Future human publication acceptance must compare the journal actor to the
authenticated publisher, not just assert that a journal row exists.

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
- The October 15 atomic-request follow-up passed 27 focused journal cases and
  all 134 database cases using local package scripts with isolated PostgreSQL 18,
  plus typecheck and fresh migration deployment/drift. It tests all six partial
  request combinations, coherent competing-admin triples, frozen legacy partial
  metadata and local never-frozen cancellation followed by refused freeze.
- Full-stack smoke, VMS suites and live erasure acceptance were not rerun for
  this Core persistence-only slice. Existing shared-fixture consumer cases are
  included in the passing Core API suite; provider wire behavior is unchanged.
