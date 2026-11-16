# Inactive five-phase governance routine

Current application composition: see [Voting application activation](voting-application-activation.md). The earlier inactive checkpoints below describe their original revisions. Activation remains opt-in and deployment profile acceptance is separate.

31 October 2026 — #295 / #132. Reuses local implementation `5e176a1`, reconciled
with the current OPEN/close/SEAL/result components. No startup, public route,
environment setting, migration or provider contract is changed.

## Current review state

#295 landed as `7869fef`, composing the writer/tally/manual services, OPEN
transport hardening and strict inactive owner. No runtime wiring was added.
Author evidence at approved `e61a29c`: 613 API + 59 focused DB checks, typecheck/
build, fresh 16 migrations/no drift. Eduardo independently reported 613 API +
494 full DB checks and fresh migrations/no drift at that head. The actual-main
merge candidate passed 614 API/typecheck/build and its tree matched the merge.
These separate runs are not additive. The 79 focused DB checks belong to earlier
`5c8acf9`, not the final owner composition.

`createInactiveGovernanceOwner` now constructs the five children privately from
one strict trusted configuration; parent and children are all disabled and expose
no activation switch. Actual deployment/profile and future active lifecycle
acceptance remain open. Earlier validation totals below are historical.

## Candidate lifecycle follow-up — 8 November 2026

The routine now has an explicit `start(intervalMs)` with no selected deployment
cadence. It starts one immediate pass, skips ticks while a pass is running, and
never queues missed ticks. Repeated starts are idempotent; stop cancels the timer
synchronously and permanently closes admission. The routine remains disabled by
default. The inactive owner still exposes no scheduler, keeps every child and
parent disabled, and is absent from app/index/environment wiring.

`stop()` retains the existing bounded outcome. `drain()` signals that same stop
and returns one retained promise for all child stop calls and the actual parent
pass. It has no additional wait bound. It returns `settled` after owned work has
settled, or `incomplete` if a child stop or parent pass rejected. A historical
`stop()` timeout remains a timeout even after the late work settles. The inactive
owner exposes the same drain boundary without enabling work.

A future app lifecycle must synchronously stop all owners before awaiting any
one drain, keep the shared pool available for admitted work, handle `incomplete`
as an operator condition, and either await actual completion or apply a separately
accepted forced-termination policy. The guarantee depends on exclusive ownership:
never start child timers or invoke child passes outside the parent. Neither drain
nor a timer cancels remote effects or accepts a deployment/grace/finality profile.

## Scheduling

`createGovernanceRoutine` exclusively owns five component instances and executes
one single-flight pass sequentially:

1. Scheduled OPEN preparation.
2. Fenced OPEN delivery.
3. Scheduled close preparation.
4. Fenced SEAL delivery.
5. Scheduled result finalization through #295's real tally/verifier/writer flow.

A failed phase is reported separately; later phases may process their own
already-durable eligible work. A SEAL acknowledgement never counts as a result.
Do not separately start timers or invoke these owned components concurrently.
The routine, close service and result service are disabled by default. The parent
exposes an explicit candidate cadence; close and result children remain manual,
and the app still has no scheduler registration.

Close preparation retains native post-lock time, confirmation, cancellation and
atomic enqueue checks. Result discovery takes one UUID-keyset page (1–100 due
finalizing motions with delivered SEAL commands). Discovery grants no authority:
the real flow captures immutable context and verifies before a fenced commit.
Refused/failed/pending rows advance the cursor so later UUIDs can progress. A
short/empty complete page wraps; an exact full page may need an empty pass before
wrapping. Subsequent passes are explicit calls, not hidden HTTP retries.

Normal terminal results leave discovery via status. A stored aggregate still
marked finalizing remains discoverable so the writer reports a terminal mismatch
as operator work without HTTP/RPC or overwriting evidence. Summaries retain
stored/replay/pending/unavailable/rejected/operator/stopped/failed counts.

## Shutdown

The parent publishes its single drain promise before synchronously signalling
ALL children, catching individual stop exceptions. This closes the old deferred
microtask signalling window and makes synchronous re-entry safe. Future phases
cannot start. Parent and child `stop()` waits are bounded; rejected child stops,
timeouts and successful stops remain distinct outcomes. The separate `drain()`
promise has no additional wait bound and tracks actual owned completion.

The result service aborts a private cooperative signal. The actual result flow
checks it before capture and between capture, HTTP, chain proof and commit. A
stopped discovery/capture cannot start a tally GET; late HTTP/proof observations
cannot start later stages or a result write. In-flight HTTP/RPC need not be
forcibly cancelled: their own bounds still apply, and the bounded `stop()` wait
may time out.
The separate `drain()` promise continues to track actual completion.
A DB commit already admitted before stop may still succeed after the wait; its
real stored/replay outcome is retained, never reported as cancelled. Stop cannot
revoke leases, cancel remote effects or authorize resends. A new instance resumes
from durable evidence, not the in-memory cursor.

## Evidence and limits

API checks cover phase order, single-flight, failure isolation, disabled/manual
behavior, synchronous and reentrant stop, all-child signalling, bounded waits and
runtime-import guards. Database checks cover result discovery, exact-once storage,
keyset wrap, stop during discovery/capture/HTTP/proof, already-admitted commit,
and inconsistent stored-state reporting. Removing synchronous signalling in a
disposable control fails the named stop regression.

The earlier real-PostgreSQL/loopback-HTTP governance fixture exercises OPEN,
ballot admission, close and SEAL with the fifth result component explicitly
disabled because its synthetic receipts are not valid decision proofs. Separate
result checks use the real JWT/client/verifier/writer with synthetic tally/RPC.
These are complementary checks, not a claimed live five-phase VMS/chain journey.
Historical short-window rows are seeded before publication guards; no guard or
published schedule is weakened.

Parent reviews, finality/deployment profile, trusted capacity/budget settings,
startup/shutdown wiring, B07 public adapters and the genuine >=30-minute
services/browser/Fuji journey remain gates. Review the implemented inactive owner and its configuration/ownership boundary;
keep runtime registration disabled until the actual profile and lifecycle are accepted.

Historical pre-owner validation: 597 API tests and 79 focused writer/governance/aggregate/schema
DB checks pass, with zero failures/skips/cancellations; typecheck/build, 16
migrations and no schema drift pass. The initial imported fixture needed a syntax
correction before the meaningful validation; the reported totals belong to the
final executable source. Full composed DB/publication and live services/browser/
Fuji acceptance were not run.


## Lifecycle follow-up validation — 8 November 2026

Node 24.18.0: typecheck and all 726 Core API tests pass. Five focused governance
DB/loopback-HTTP tests pass on disposable PostgreSQL 18.6 using a non-superuser
CREATEDB owner. The new DB regression pauses an admitted preparation, lets stop
reach its wait bound, then completes a real OPEN-command transaction while drain
still retains the pool boundary. No subsequent provider delivery starts. API
checks cover busy-tick coalescing, repeated start/stop, invalid cadence, late
completion, stalled child stop, reentry and incomplete shutdown.

The full DB suite, live VMS/chain/browser journey, process termination/restart,
startup failure and deployed timing/grace profile were not exercised. No runtime
entrypoint, route registration, environment, provider contract or schema changed.


### Review test hardening — 8 November 2026

The follow-up review exposed observation-order gaps in two drain regressions.
The API assertion now waits through an event-loop turn, and the DB assertion
runs after the database count. The DB failure path also releases and awaits its
admitted pass before fixture teardown. Timer spies assert one allocation across
two starts, one cancellation on drain and no allocation after stop. The inactive
owner test checks the exact `settled` result. Shutdown wording distinguishes the
bounded stop wait from actual drain completion.

All 27 focused API checks, five focused DB checks and test typechecking pass.
The final DB test was rerun after the teardown correction. Six disposable
negative controls fail the intended assertions: premature API drain, premature
DB drain, removed interval cancellation, removed stopped guard, removed existing
timer guard, and a facade wired to stop instead of drain. Production source was
restored after each control; this follow-up changes tests and documentation only.
