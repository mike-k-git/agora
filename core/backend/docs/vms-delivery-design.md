# Core durable VMS delivery — proposal for #132

**Status: provider-guarantee direction confirmed on #132; implementation details
and acceptance evidence remain pending.** This document describes the Core/database
implementation plan and records the VMS owner's cancellation clarification.
It does not authorize runtime delivery activation.

## References and ownership

- [Accepted contract v2](https://github.com/mike-k-git/agora/issues/132#issuecomment-5850418801)
  and its [approval](https://github.com/mike-k-git/agora/issues/132#issuecomment-5854505826).
- [OPEN/erasure ordering discussion](https://github.com/mike-k-git/agora/pull/137#issuecomment-5920990812).
- [VMS owner decisions](https://github.com/mike-k-git/agora/issues/132#issuecomment-5973479797)
  select option A and clarify insufficient-funds handling for older attempts.
- [VMS identity-insertion race, #94](https://github.com/mike-k-git/agora/issues/94).
- [Bounded provider-contention clarification](https://github.com/mike-k-git/agora/issues/94#issuecomment-5983589881)
  permits transient retryable contention without a Core subject dependency barrier.
- [Erasure fixtures, #145](https://github.com/mike-k-git/agora/issues/145) and
  [Core classification decisions](https://github.com/mike-k-git/agora/issues/145#issuecomment-5970906844).
- `RFC.md` I4 and D11 define frozen eligibility and account-erasure ordering.
- [Motion status journal](motion-status-journal.md) records #170's actual Core
  lifecycle transitions inside fenced completion and the agreed request-time
  cancellation metadata/deletion protections. It does not activate delivery.

Core owns the outboxes, snapshots, dispatch scheduling, domain state and
operator recovery. VMS owns request processing, its transaction ordering,
tombstones and anchoring. Mikhail owns the #94 fix and its provider acceptance
tests. Core must not infer that the guarantee is deployed from VMS internals or
the API version alone.

## Baseline before the fenced-outbox slice

- Roster freeze commits a complete immutable snapshot and one unique `OPEN`
  command in a transaction. Commands are unique by motion and operation.
- Freeze takes an organization boundary and sorted shared user lifecycle locks.
  Account erasure takes the exclusive subject lifecycle lock and atomically
  pseudonymizes the user and queues its immutable event.
- The Core OPEN serializer/client is fixture-tested but has no runtime caller.
- Motion commands have `PENDING`, `DELIVERED`, `BLOCKED`, retry scheduling and
  attempt counts. They have no lease ownership token or attempt journal.
- Erasure delivery currently uses `next_attempt_at` as its lease deadline;
  completion/rescheduling writes match only `event_id`. Its signer and outcome
  handling still need the separate #145 consumer slice.
- `requeueTerminal()` already supports replaying a delivered, duplicate or blocked
  erasure event. That is a repository/service capability, not a documented
  operator command, and does not prevent #94.

## 1. Claim ownership and transaction boundaries

Add explicit lease fields to **both** delivery records: `lease_token` and
`lease_expires_at`. Keep `next_attempt_at` for retry eligibility rather than
overloading it with ownership. Field names and migrations remain to be reviewed.

Each claim creates a new unpredictable token and increments the attempt count.
Use the database clock for deadlines and compare-and-set conditions. A small
`FOR UPDATE SKIP LOCKED` claim transaction selects due, operation-eligible work
in `(next_attempt_at, id)` order. It commits before token signing or HTTP I/O.

Claim only work that can be dispatched immediately. The first worker version
claims one item per available execution slot, not a large sequential batch whose
leases expire before its later requests start. An unrelated blocked event must
not prevent eligible work later in the queue from being selected.

Every completion, retry, heartbeat and operator transition checks current
status and lease ownership. Completion/rescheduling also checks the deadline:

```text
job is PENDING
AND lease_token equals this attempt's token
AND lease_expires_at is later than the database's current time
```

A zero-row update means ownership was lost; the stale worker cannot change
delivery state, domain state or ordering decisions. An operator replay changes
the generation/lease token so late responses from the old generation cannot
complete the new one. Terminal rows cannot be rescheduled by stale callbacks.

For OPEN completion, atomically record the validated transaction hash, command
status and any permitted domain transition. Store delivery evidence on the
command or a separate outcome record: the frozen snapshot itself stays immutable.
`completed_at` on a blocked command means automatic delivery stopped, **not**
that VMS finished every request or anchoring has resolved.

No Core transaction or user lifecycle lock spans HTTP/chain I/O. Lock and statement
timeouts remain bounded. Worker transactions do not acquire organization/user
lifecycle locks or lock another job while holding their own. Domain completion
locks its motion before its own command; claims never lock domain motion rows. Verify the complete
lock graph with enqueue, cancellation, completion and operator replay tests.

## 2. Persist attempts before dispatch

A lease prevents duplicate ownership in Core; it does not fence VMS requests.
Maintain an attempt journal with stable job identity, generation/token, dispatch
state, timestamps and sanitized outcome evidence. Do not store JWTs or copy
personal payloads into the journal; the payload source remains the immutable
snapshot/event.

Use these logical checkpoints, separately from delivery status:

| Attempt checkpoint | Meaning |
| --- | --- |
| `CLAIMED` | Work is leased; no dispatch permission has yet been recorded. |
| `MAY_HAVE_DISPATCHED` | Permission is durably recorded before the HTTP call; the call may have reached VMS. |
| `RESPONSE_OBSERVED` | Status and validated outcome evidence were received. |
| `UNRESOLVED` | Dispatch may have happened, but there is no accepted completion evidence. |

The transition from `CLAIMED` to `MAY_HAVE_DISPATCHED` must check the current
lease in one short transaction. A reclaimed worker cannot
start from an old `CLAIMED` token. Once permission was committed, a worker can
still pause before sending: this uncertainty is real and remains journaled.

Crash/timeout after dispatch permission is not evidence of non-delivery. Expiry
reclaims Core ownership but preserves the old attempt's uncertainty. A late worker
may record evidence for its own attempt; only the current owner may interpret it
and apply fenced job/domain transitions. Signing errors and invalid local snapshots
stop the affected job for operator intervention rather than becoming transport
retries through a catch-all worker handler.

## 3. Delivery outcomes

Use accepted fixtures, stable request identity and the same immutable payload on
each attempt. Mint fresh credentials for retries. HTTP outcomes and ordering
evidence are separate concepts.

| Outcome | Durable handling |
| --- | --- |
| OPEN `200` with the exact valid success shape | Record receipt and mark command delivered. |
| Erasure `204` with no body | Mark event delivered, including exact replay. |
| Connection failure, timeout or interrupted response read | Remain pending; record unresolved dispatch and schedule retry. |
| Documented OPEN/erasure lock `503` | Remain pending and back off. |
| OPEN anchoring-incomplete `503` | Remain pending; cancel stays behind unresolved OPEN. |
| OPEN insufficient-funds `503` | Proves only that this request did not broadcast. With an older unresolved attempt, continue retrying OPEN and withhold CANCEL; an empty wallet requires operator action. |
| OPEN parameter/roster `409` | Stop the conflicting command. |
| OPEN cancellation `409` | Reconcile to `CANCELLED_BY_ADMIN`; do not blindly retry. |
| Commitment inconsistency, service auth failure, `422`, any `500`, malformed success or unknown outcome | Operator-required; stop that job's automatic retries. |
| Erasure `subject_already_erased` / `event_id_conflict` `409` | Operator-required for that event; never report successful duplicate delivery. |

Retryable OPEN outcomes must not exhaust into cancellation or fabricated success.
Use bounded exponential backoff with jitter; due work remains durable across
shutdown. Exact network deadlines and lease margins need implementation review:
Mikhail confirms an OPEN/SEAL request can wait 30 seconds for its receipt plus RPC
and lock time. The OPEN client tests currently use a 40-second request budget;
a lease must cover
signing, that full header/body budget, and completion margin. Neither waiting
for a lease nor waiting for an arbitrary longer timer proves remote quiescence.

The confirmed direction keeps a motion `PUBLISHED` while OPEN is unresolved and
promotes it
to `OPEN` only after validated success when its current domain state permits it.
A durably recorded cancel intent suppresses late promotion to OPEN. CANCEL is
not sent while an older OPEN attempt remains ambiguous, even if a later request
reports insufficient funds. Retry OPEN until the documented non-503 outcome
resolves the command; operator-required outcomes still require operator handling.
While the wallet remains empty, do not manufacture completion or automatically
cancel to drain the queue.

The existing client's `retry-or-cancel` class is a per-request hint, not permission
for the worker to override command history. The shared fixture documentation and
consumer ordering tests must encode this clarification with the VMS owner; it
does not change a response's wire status/body.
Pending-state HTTP/frontend presentation and later SEAL/CANCEL consumers need
their own interface review and fixtures before activation.

### OPEN worker implementation slice

The OPEN worker consumes only the immutable frozen snapshot and records dispatch
permission immediately before delivery. It is disabled by default and has no
`index.ts` runtime caller. Each execution slot claims one command immediately;
manual and scheduled passes share a single-flight guard. Retries use bounded
exponential backoff with jitter, and shutdown stops new claims with a bounded
wait for the current request.

Completion takes the motion lock before the command lock and atomically fences
the attempt observation, command outcome, validated receipt and permitted motion
transition. Only a current unexpired owner can apply domain/receipt writes. A
durable CANCEL command suppresses `PUBLISHED` to `OPEN` promotion; a newer closed
or cancelled motion is not reopened. Cancellation responses preserve Core-owned
cancellation metadata. The first receipt requires delivered state, remains
immutable across operator replay, and a contradictory receipt blocks the command.
Existing commands are not backfilled with fabricated receipts.

Dispatch checks actual remaining lease time against the client's configured HTTP
budget plus the completion transaction's 5-second acquisition budget, 60-second
execution budget and a 5-second margin. A 40-second client therefore requires
more than 110 seconds remaining; the worker's default lease is 120 seconds.

Both retry classes remain OPEN retries. In particular, an attempt recorded as
`UNRESOLVED` may have an observed `anchor_insufficient_funds` error code. Future
CANCEL eligibility must inspect individual attempt evidence/error codes rather
than infer ambiguity from the journal state alone. Non-broadcast evidence for
one request never clears older ambiguous or legacy attempts. This slice adds no
CANCEL dispatcher or eligibility guard.

## 4. Provider-owned OPEN/erasure safety (option A)

### Core erasure consumer implementation slice

The consumer signs the unchanged event with `VMS_ERASURE_PRIVATE_KEY_BASE64`,
`typ: voting-erasure+jwt`, `aud: account-erasure`, and `iss/sub: core`. It never
falls back to the OPEN/SEAL service key. Empty `204` responses, including exact
replay, deliver the event. Both erasure `409`s, authentication/validation errors,
all `500`s and unknown responses block the individual event for operator action.
Only documented lock `503`s and transport/header/body interruption retry. Local
invalid events and signing failures block before HTTP; error bodies are not logged.
Historical `DUPLICATE` records remain intact; operator replay retains their event
ID/payload and a valid empty `204` records delivered, not a new duplicate outcome.

Core's defaults are a **15-second HTTP deadline and a 120-second lease**. The
HTTP default accommodates the global lock plus several row-lock waits, but is
not a total VMS latency guarantee: each lock acquisition has its own 3-second
timeout and the number of affected roster rows is unbounded. Operators may tune
the client deadline up to 30 seconds; timeouts remain safely replayable. Dispatch
requires more than HTTP + 5-second transaction acquisition + 60-second completion
transaction + 5-second margin remaining on the database clock (85 seconds with
the default deadline). Concurrent manual/scheduled passes are single-flight,
disabled services cannot manually dispatch, and shutdown stops further claims.

This slice changes only Core configuration. Existing Compose defaults explicitly
pass 5 seconds/60 seconds and do not forward the new erasure key. An owner-reviewed
configuration follow-up must forward `VMS_ERASURE_PRIVATE_KEY_BASE64` and supply
the revised deadline/lease before enabling delivery. Disabled legacy configuration
remains startup-compatible; enabled configuration fails closed if the dedicated
key or lease budget is missing. No credentials, fixtures or shared Compose files
are changed by the consumer slice.

[#149](https://github.com/mike-k-git/agora/pull/149) implements the provider lock
and is merged. Deployment to every reachable provider remains a prerequisite;
a mixed rollout or existing raced links are not repaired merely by merging it.
Operator replay of original events remains the repair path for historical links.
Delivery stays disabled by default until that deployment and end-to-end erasure/
replay acceptance are verified.

### Why a single worker or expiring lease is insufficient

```text
A records OPEN dispatch permission and sends a request naming subject U.
A times out; VMS may still be running, or A may have paused before sending.
A's lease expires; B obtains a new lease.
B finishes/reconciles an OPEN attempt and prepares erasure for U.
A's older attempt can still run across the erasure transaction.
```

Core fencing can reject A's database update. It cannot reject A's HTTP request in
VMS. A latest non-503 response, `BLOCKED`, process-local single-flight, or a lease
deadline alone therefore cannot establish that #94 is unreachable.

### Confirmed provider boundary

Mikhail selected the VMS-owned #94 guarantee: when the subject tombstone commits
before an
OPEN transaction commits, that OPEN cannot leave a real subject identifier in a
roster row. Provider acceptance tests must include delayed and concurrent requests.
This keeps correctness independent of Core worker pauses and failover and avoids
indefinitely delaying erasure behind anchoring. It does not require Core to change
VMS implementation or assume a new wire request field.

Core does not implement subject dependency edges, a subject-dispatch gate or a
barrier-release condition. Once the #94 guarantee is verified on the deployed
provider, OPEN and erasure may progress independently. Core lease fencing remains
necessary for its own durable state, and OPEN/CANCEL ambiguity tracking remains
necessary for the separate anchoring race.

The provider's existing exact erasure replay returns 204 and clears matching
roster links again. Mikhail confirmed fenced operator requeue is safe with that
behavior. A repair replay is useful recovery, not a substitute for the #94
activation prerequisite.

## 5. Operator actions and rollout

- Expose narrowly authorized inspect/requeue actions in a separate Core operability
  slice. Preserve stable IDs/payloads and fence old generations. Log job IDs and
  sanitized codes, not subjects, request bodies, credentials or raw remote errors.
- Requeue cannot convert an unresolved request into proof that it finished.
  Unresolved OPEN anchoring still constrains CANCEL after replay.
- Deploy all Core senders with the same fenced claiming/completion rules. An older
  sender that writes by event ID alone can still corrupt newer Core delivery state.
- Keep workers disabled while adding/backfilling lease/journal metadata.
  Existing rows without dispatch history cannot be assumed never dispatched.
  Verify quiescence or preserve their uncertainty during coordinated rollout.
- Land/review #145 fixtures, then the dedicated Core erasure signer and consumer
  classification tests. Do not overwrite historical `DUPLICATE` rows as a side
  effect of changing how new responses are classified.
- Enable each runtime path only after its migration/consumer acceptance checks and
  relevant smoke flow pass. Erasure additionally requires #145 fixture acceptance
  and the verified #94 fix on every reachable VMS instance. This provider gate does
  not prevent implementing and testing the Core fenced-outbox/OPEN worker slices.

## 6. Acceptance matrix before implementation is considered complete

### Core/database

1. Concurrent claimers obtain distinct jobs; a busy row does not block later work.
2. Crash after claim but before dispatch permission safely allows takeover.
3. Crash after dispatch permission retains uncertainty even if no bytes were sent.
4. Timeout/expired lease followed by a late success or failure cannot overwrite
   a newer generation, delivered job, retry schedule or motion state.
5. Claim capacity/deadline checks prevent dispatch of queued work with expired leases.
6. Snapshot freeze, erasure, cancel intent, completion and
   operator replay have bounded waits and no deadlock across their lock graph.
7. A cancel intent concurrent with successful OPEN cannot reopen a cancelled motion.
8. Operator requeue preserves immutable payload/identity, fences stale completions
   and does not bypass OPEN/CANCEL ambiguity handling.
9. Startup/backfill with existing jobs does not incorrectly classify unknown attempts
   as safe. Migration failure leaves existing persistence usable.

### Provider/consumer ordering

10. Deterministically pause OPEN around subject/tombstone processing; commit erasure
    in the conflicting ordering; assert no retained real subject identifier.
11. Timeout and take over a lease while the older request is still running; prove
    the #94 guarantee against that request and reject stale Core state updates.
12. Pause an old worker after dispatch permission but before HTTP; resume it after
    a newer attempt succeeds and erasure starts. It must not reintroduce identity.
13. Multiple OPENs naming one subject, and one OPEN naming several erased subjects,
    preserve erased identity under #94. Unrelated events have no Core dependency
    barrier; bounded provider lock contention may return retryable `503`, and
    retries progress once contention clears. Provider locks are released before
    anchoring/network I/O.
14. A later insufficient-funds/terminal response does not silently settle an older
    ambiguous attempt; provider evidence determines the allowed cancel transition.
15. Late/operator-replayed OPEN and erasure requests leave frozen units/weights,
    roots, proofs, receipts and tallies unchanged; erased subjects cannot vote.

### Fixture and runtime integration

16. Existing OPEN fixtures and #145 erasure fixtures drive classification and signing
    tests, including both terminal erasure conflicts and no automatic `500` retry.
17. Full header/body timeout, malformed success, signing failure and independent
    blocked-event behavior are covered without relying on arbitrary sleeps.
18. Cross-service smoke proves durable open, retry/replay and erasure behavior before
    later ballot/seal/receipt/tally consumers are enabled in their own slices.

## Recorded decisions and remaining implementation review

| Topic | VMS owner response on #132 |
| --- | --- |
| OPEN/erasure safety | Option A: Mikhail closes #94 before Core enables erasure delivery; #94 acceptance criteria are the provider tests. |
| Core subject barrier | Not needed with option A. |
| Older ambiguous OPEN plus insufficient funds | No immediate CANCEL. That response proves only the current request did not broadcast; keep retrying OPEN and wait for operator funding. |
| Pending domain state and cancel intent | Confirmed from the VMS side. |
| Request budget | Account for up to 30 seconds of receipt wait plus RPC and lock time. |
| Fenced erasure replay/backfill direction | Confirmed; exact erasure replay returns 204 and clears roster links again. |

Field names, migrations, attempt-evidence reconciliation, exact deadlines and
pending HTTP/frontend representations need review in their implementation slices.
The VMS owner must record the clarified cancel semantics in shared fixture
documentation/tests; Core will review those artifacts and apply the worker guard.

Split implementation into Core persistence and fencing, erasure consumer alignment,
dispatch worker, and runtime integration slices. Each activation slice must carry
the corresponding acceptance
evidence; internal schema work alone is not end-to-end delivery completion.
