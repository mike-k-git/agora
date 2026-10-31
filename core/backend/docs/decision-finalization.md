# Inactive verified aggregate writer — #192 / #276

Main-targeted inactive integration in #295. Storage #287, verifier #286 and
canonical provider vectors #293 are landed and independently reviewed. The
remaining writer/transport/governance composition needs its own review; landing
it does not authorize runtime activation.

Current main composition: **613 API + 79 focused writer/governance/aggregate/schema
DB tests pass**, typecheck/build, fresh 16 migrations and no drift. Earlier counts
below are historical source/composition evidence, not additional current checks.

## Private authority and phases

`createDecisionFinalization(prisma, { verification, lifecycleTimeouts })` constructs
the actual decision verifier from trusted internal options. It does not accept an
injectable verifier/`inspect()` adapter or a caller `verified: true` assertion.
All context and write handles are frozen, per-instance WeakMap identities; copied,
forged, wrong-phase and cross-instance handles have no authority.

1. `capture(motionId)` locks motion → commands in UUID order → existing aggregate.
   It checks a fresh post-wait READ COMMITTED state: due `SEAL_IN_PROGRESS`, absent
   stop/cancellation intent, delivered canonical SEAL receipt, timely delivered
   OPEN evidence and the frozen HEADCOUNT policy/units. Missing legacy evidence
   is refused, never inferred from motion status. Unit reads are bounded by the
   verifier's configured capacity; command identity is bounded by existing unique
   `(motion_id,type)` constraints.
2. The private capture retains exact context/command and lifecycle fingerprints.
   SQL serializes native timestamps (including microseconds), command generation/
   leases/receipts and the latest journal id before hashing; JS Date conversion
   does not round away a fence change. Frozen policy/units are captured rather than
   reselected from live memberships. `inspectCapture()` returns a defensive copy
   for internal transport/composition, not a public response.
3. `verify(capture,tally)` releases all DB locks first, then runs the actual
   context/digest/signature/trusted-block verifier. The strict verifier parses and
   clones untrusted tally input before RPC. Only its genuine handle can mint this
   composition's private write handle, bound to that exact capture. Pending,
   unavailable or invalid evidence mints nothing and writes nothing.
4. `commit(writeHandle)` re-locks in the same order and performs fresh post-wait
   reads. With no aggregate, it requires the exact captured lifecycle and context
   fences, current admission and `SEAL_IN_PROGRESS`. It inserts the aggregate and
   updates the matching terminal status/journal in one transaction with explicit
   NULL worker attribution. A SQL/journal failure rolls back the result and status
   but preserves the previously committed SEAL receipt; no HTTP retry or reseal
   is inferred from the SQL error.

No transaction spans signing, tally HTTP or RPC. The module itself has no tally
HTTP transport, discovery, timer, job registration, normal runtime importer,
public route or configuration reader. Existing server-side lifecycle lock and
statement timeout validation is reused; it chooses no new deployment profile.

## Replay and conflicts

An existing aggregate is never overwritten. A second genuine capability compares
every retained provider field, including unsigned exact timestamp/count/hash,
signature/version, motion/SEAL identity and frozen policy/root, plus chain id,
contract, writer and tag policy. Any difference is an operator conflict. Equality
also requires the current matching terminal status, no stop intent and unchanged
captured context/commands before returning read-only replay. No journal row,
timestamp, receipt, retry schedule or verification observation changes on replay.

A later independently verified block number/hash/time or verification timestamp
is not a different provider result. Keep the first recorded observation. A changed
trusted chain/contract/writer is not such a metadata-only difference.

If capture finds an already stored result with its matching terminal status, it
returns only `already-finalized` and does not re-verify it against a later/reset
chain. It neither exposes result fields nor turns motion status alone into proof.
Already in-flight independent verification may still finish, but cannot erase or
replace the stored result. A legacy terminal without an aggregate remains legacy,
not a synthesized validated result.

Only `passed→CLOSED_YES`, `failed→CLOSED_NO`, `no_quorum→CANCELLED_NO_QUORUM` are
written. No outcome enqueues CANCEL, reopens voting, extends a window or changes
command delivery/retry authority. The retained hash remains internal: #286 withholds
verified public hash/link display until trusted receipt/Committed-log binding is
separately implemented.

## Trust and acceptance boundary

Proof attests the provider aggregate at the recorded trusted block. It is not an
independent secret-ballot recount, a chain lock across the DB commit, or a promise
that dev Anvil can never reset. Fuji finality compatibility remains the verifier's
trusted deployment option; no #283 rollout switch is enabled here. No raw ballots,
choices, salts, user identities, RPC URLs or credentials are added to result
storage or logs. Existing synthetic-only/real-data retention gates remain intact.

Database consumer tests use actual cryptography and the Core DB but synthetic
signing keys/RPC responses and pre-upgrade historical schedules. They are not
canonical provider vectors, a real RPC/provider/browser test or a real >=30-minute
voting journey. The local dependency fixture reuses #268/#286's files and existing
noble 2.4.0/lockfile patch; no new dependency version or shared contract is selected.
The writer's own diff stays under `core/backend/**`.

Remaining before activation: independent #295 composition review, measured
provider budgets/finality/lag, accepted trusted deployment/profile and lifecycle,
B07 public adapters and the real voter/result/own-receipt journey. Schema, crypto
and vector parents are landed; actual bounded tally/manual governance composition
is present but unregistered. See `governance-activation-review.md` for G1–G8.

## Historical 31 October review composition

Reuses the existing `7dea241` writer unchanged, composed with corrected #268/#286 verifier and #287 storage. The new DB regression proves padded provider strings survive actual verification/storage, exact replay adds nothing and changed spelling conflicts without overwrite. No runtime activation, route, scheduler or public result DTO is added. #293 vector consumption and these parent approvals were pending at that historical checkpoint; both are now complete. Review writer ownership/fences, atomic aggregate/status/journal and rollback tests; this is not approval of inherited prerequisites.

## 31 October writer correctness review

No new production-code defect found in the reviewed capture/verify/commit paths. Checked native post-lock admission, motion→command→aggregate lock order, immutable roster binding, capability ownership, exact signed/unsigned replay fields, status/journal atomicity, and absence of DB locks across RPC. The writer source is byte-identical to the previous #295 head.

Added real-DB regressions for capture observing an OPEN requeue committed during a command-lock wait; stored-aggregate/terminal-status mismatch on capture and replay; and a restarted composition recognizing an existing result without querying a reset chain. Removing the capture readiness recheck in a disposable source copy fails the intended new race test.

This composition passes 548 API tests, typecheck/build, fresh 16 migrations/no drift, and all 58 focused writer/aggregate/schema DB checks, with no failures/skips/cancellations. It includes all seven canonical decision digests, signature recovery and three rejected decimals. Full composed DB/publication, non-superuser deployment-role, browser, live VMS/Fuji and process-crash acceptance were not run. Parent reviews and the finality/runtime profile remain gates.

## Tally transport composition

`decision-result-flow.ts` now composes the actual tally client and this writer as an inactive one-motion pass. See `decision-result-flow.md` for the phases, failure rules, review and validation. The writer itself remains unchanged; runtime registration and public DTOs are still separate.
