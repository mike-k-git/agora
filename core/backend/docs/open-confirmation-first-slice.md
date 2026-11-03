# OPEN confirmation and operator cancellation — inactive #210 first slice

Implements the [22 October Core decision](https://github.com/mike-k-git/agora/pull/210#issuecomment-6338218766)
and the [provider boundaries](https://github.com/mike-k-git/agora/pull/210#pullrequestreview-5606223966).
The migration and Core changes are a review candidate, not deployed activation.
No public route, scheduler, OPEN/CANCEL worker or signer is registered or enabled.

## Confirmation

`motion_commands.first_confirmed_at` and `first_confirmation_timely` are a nullable,
write-once pair for OPEN only, bound to its existing immutable provider receipt.
They do not reuse mutable `completed_at`. No timestamps/classifications are
backfilled. A prior receipt or legacy attempt without confirmation evidence stops
for review rather than gaining invented history. Real-data migration/disposition
is outside the agreed synthetic-only slice.
The confirmed motion deadline is also protected against later edits, so the
write-once classification cannot silently refer to a replaced `closesAt`.

Completion locks the motion, command and attempt before accepting the current
unexpired lease. The lease update returns one fresh PostgreSQL timestamp as text,
preserving microseconds. Receipt/evidence, command completion and any journal
transition commit together. Rejected/stale completions cannot write confirmation.

The production SQL predicate is strictly `accepted_at < closes_at`: equality is
late. An accepted timely sample followed by a commit after close remains timely
(E3); this promises neither commit-before-close nor usable voting time. Exact
replay preserves the first pair. A conflicting receipt stops for review.

A timely receipt promotes only PUBLISHED without CANCEL/operator stop intent.
A late receipt is retained with delivered OPEN bookkeeping, but Core stays
non-votable PUBLISHED: no transient OPEN journal, SEAL or result is manufactured.
The boolean records timing, not authority to override another stop/closing state.

## Motion-targeted cancellation

The recovery CLI adds `inspect-motion` and `cancel-motion`; see the
[operator procedure](operator-recovery.md). Host execution/database permissions
remain the authority. There is no HTTP endpoint, fake administrator, caller-supplied
UID/GID or force flag.

Inspection returns motion ID, status, expiry, timing classification, routing and
a SHA-256 expected-state fence. The fence covers SQL-precision motion/deadline,
admin request metadata, every command/lease/receipt and every attempt observation,
plus any operator intent. It is not an authorization credential and prints no
lease token, roster, account data or provider error. Inspection is motion-targeted;
it is not the deferred discovery sweep or condition-event system.

Cancellation uses request-ID advisory lock -> motion -> sorted commands -> sorted
attempts, with the existing bounded lifecycle transaction timeouts. It rechecks
the fence and post-lock DB time. Only expired PUBLISHED, never-timely-confirmed
motions without admin cancellation, SEAL or existing cancellation intent qualify.
Unknown prior receipt/confirmation refuses. Preparation either finishes first and
invalidates the inspection, or observes completed local cancellation and fails.

`motion_cancellation_requests` is both immutable operator audit and durable stop
intent. It holds request/motion UUIDs, expected fence, closed reason code, trusted
UID/GID, local/remote route and database time. Request IDs share a namespace with
existing delivery recovery: both action families take the same advisory lock and
refuse cross-family reuse. Identical concurrent replay returns the original result;
conflicting actor, motion, fence or reason refuses. One intent per motion prevents
duplicate logical cancellations. Audit/domain/command writes commit or roll back
together.

- **Local:** no OPEN command, or complete attempt-count/history with no legacy
  uncertainty, no receipt, and no attempt ever dispatched. Keep frozen artifacts
  and attempts. Journal `CANCELLED_BY_ADMIN` with NULL Core-user actor; trusted
  attribution remains in the operator audit. Preserve admin request fields as-is.
  Do not fabricate an OPEN or CANCEL delivery acknowledgement.
- **Remote:** dispatch may have happened. Record one pending CANCEL and retain
  PUBLISHED/receipt/history. This is queued intent, not remote completion. The
  future CANCEL sender must resolve the original OPEN history under the accepted
  success/cancelled/retry/retry-or-cancel/conflict/operator predicates. Neither
  expired leases nor BLOCKED/401 prove that older requests stopped.

Claims exclude stopped OPEN commands. Final dispatch locks the command and checks
the immutable intent; a database attempt trigger also serializes that check on
the command. Thus a claimed worker cannot send after a local abort. If dispatch
obtains permission first, cancellation sees its durable timestamp and uses the
remote route instead. Requeue/heartbeat cannot remove the stop intent. HTTP and
signing remain outside transactions.

## Compatibility and remaining gates

Deploy schema before the new binary, only through the separately approved rollout.
All older OPEN senders/writers must be stopped before activation: an old binary
does not apply the new confirmation clock. Existing data receives no guessed
confirmation. This candidate does not claim real-data/legacy rollout acceptance.
PostgreSQL migration takes the full affected table lock set with bounded NOWAIT
retry and commits DDL atomically. The database protections are not authentication
against its owner.

Required first-slice coverage: E1–E3, E9–E10, E12 in
`tests/database/open-confirmation.test.ts`, plus CLI validation/attribution tests.
Boundary tests include the production SQL predicate at microsecond equality,
real completion lock waits, post-sample commit delay, both preparation/abort lock
orders, already-claimed dispatch refusal and cross-family request-ID conflicts.
Historical journal fixtures remain historical schemas; they install the newer
completion schema before executing current completion code.

Deferred: condition events, discovery sweep, remaining E-tests, warning/notification
delivery, full OPEN reconciliation purpose and CANCEL sender, SEAL/result workers,
frontend/BFF/provider/deployment composition and runtime activation. A pending
CANCEL is intentionally not consumed in this release. No tests here prove that
voting or cancellation is deployed end to end.

## Local verification — 22 October

- 223 API/unit tests and 182 DB tests pass, no skips. The DB suite includes
  explicitly historical migration cases as well as the current 13-migration
  schema; it is not a claim that every historical test runs the upgraded schema.
- The 18 focused confirmation/cancellation DB tests pass again after adding the
  post-close replay assertion; the two new CLI tests cover validation, trusted
  attribution and metadata-only output.
- Both TypeScript checks, build, all 13 migrations, Prisma validation and the
  schema-vs-disposable-database no-drift check pass.
- Disposable negative controls fail for the intended assertions: replacing `<`
  with `<=` makes equality incorrectly timely; removing both application/SQL
  dispatch stop checks permits an already-claimed OPEN after local abort.
- These are local Node 24/PostgreSQL 18 checks with synthetic data, not hosted
  smoke, frontend/BFF, live VMS, publication-candidate or deployment acceptance.
