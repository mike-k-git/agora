# Inactive manual SEAL orchestration — #192 / #265 Slice A

28 October 2026. Local implementation composes #275 `7089088` persistence with
#271 `5d010f7` (including #266/#262) and current main `eb079ef`. Dependency-only
merge/Set-deduplication base is `0a77375`; new implementation/source/tests are
`9181eff` (initial implementation `0baf809`, then receipt-conflict counter fix).
Provider/contracts/frontend/infra bytes are inherited from main, not
edited by this increment. No runtime registration, deployment setting, public
route, polling worker, shared contract change or result finalizer is introduced.

## One manually invoked, disabled-by-default pass

`createSealDeliveryService` receives the existing repository and one-send client.
`runOnce()` defaults to no IO unless explicitly enabled by a trusted caller. It is
single-flight, including reentrant calls. There is **no `start()` or interval**.
Required options are `pageSize`, `leaseSeconds`, `minimumRemainingSeconds` and
`stopTimeoutMs`; no production profile or hidden retry/backoff default is chosen.

For each bounded UUID-ordered discovery page:

1. Capture/validate the page before per-item waits. Reject oversized, malformed,
   duplicated/out-of-order pages rather than trusting them as claim authority.
2. Advance an in-memory cursor past each candidate, including domain-invalid/busy
   refusals and a candidate whose processing later throws. Restart the sweep after
   a short/empty page. This cursor is discovery progress, not durable disposition.
3. Claim one candidate, validate/capture its exact identity and target, then prepare
   locally **after the claim transaction has ended**. Metadata lease dates never
   replace native repository checks. No later candidate is preleased.
4. A preparation no-send outcome uses the local persistence API with actual phase
   `claimed`. An unexpected preparation exception is fixed `invalid_seal_preparation`
   under the client's local-only preparation contract, not provider text.
5. Obtain fresh native dispatch permission with the fixed supplied allowance.
   Refusal means no HTTP and no fabricated local/remote observation. Capture the
   opaque prepared handle before waiting; it remains bound to its client/target.
6. Check stop state again, then invoke `send` once. The existing client owns the
   total monotonic preparation/HTTP deadline, credential recheck, body bound and
   abort-resistant race. It never blindly resends on a service-token 401.
7. A send no-fetch outcome uses actual durable phase `dispatching`, preserving its
   permission history. A send exception is conservatively transport-unknown; never
   infer that fetch was not entered. Map/validate the existing diagnostic before
   the corresponding failure/hold writer. A receipt uses acknowledgement persistence.
8. Await persistence before the next claim. Persistence exceptions propagate,
   stop the pass and are **never caught as HTTP failures or successful scheduling**.
   Repository fences decide whether an observation may apply. Stale/refused/
    already-recorded completion is not counted as newly acknowledged/retried/held.
    An applied receipt conflict counts as a hold, never an acknowledgement; the
    receipt writer has already persisted the blocked disposition atomically.

Aggregate counters distinguish `acknowledged`, `retryScheduled`, `held`,
`localHeld`, `notApplied`, dispatch refusal and interrupted-before-send work.
The #275 review follow-up blocks every known no-fetch local failure for operator
repair rather than creating endless attempts. `localHeld` counts only an applied
hold; it does not fabricate a remote response or alter the retained attempt phase.
No counter means a finalized result. The motion remains in closing; result reads,
integrity validation and aggregate persistence require the separate Slice B contract.

## Shutdown and timing qualifications

`stop()` permanently disables new discovery/claims/sends, and reports local `idle`,
`drained` or `timed-out`. A stop before the queued pass starts prevents discovery IO.
A stop during claim/preparation/permission leaves the actual durable attempt phase
intact; it does not invent a shutdown-as-signing-failure diagnostic or fake retry.
Known client failures/observations already obtained may still be persisted under
normal fences. A late HTTP result after bounded stop is persisted if permitted,
but never starts a new claim/send. Drained means local pass completion, not remote
rollback; timed-out is explicitly not proof of cancellation or quiescence.

Constructor validation requires a lease strictly greater than the fixed allowance,
and an allowance exceeding the client budget plus existing DB max-wait/transaction
component limits. This is only a **minimum component floor**, not a measured VMS
route bound, remote-quiescence guarantee or newly selected deployed margin. C04's
mixed queue/lost-receipt measurements and reviewed generous allowances remain
mandatory before activation. The repository's durable gap/dispatch-relative
spacing and all stale/native-time/history/receipt fences remain authoritative.

No DB transaction spans signing or HTTP. Routine logs contain only aggregate
counters or fixed `seal_delivery_pass_failed` / bounded shutdown fields: no command/
motion IDs, lease token, credential, hash, tally/ballot body, raw error or even
caller-controlled error name. An error logger cannot replace a persistence error.
The manual caller must handle the rejected pass; there is no hidden retry timer.

## Deterministic test scope and non-claims

Unit tests cover default disabled behavior; queued stop; validation floors;
one-at-a-time ordering while HTTP/persistence waits; reentrancy; cursor progress;
phase routing; unknown vs retry/hold; stale counting; original persistence-error
propagation/log privacy; shutdown at each stage; bounded stop/late observation;
and target/claim/preparation capture against mutation.

Real PostgreSQL composition uses actual scheduled OPEN preparation/delivery and
scheduled close enqueue on genuine historical pre-publication short windows with
all guards intact. All 17 real SEAL fixture bodies traverse the actual client,
mapper, orchestration and repository; success receipt matchers only become dummy
canonical hashes. Additional cases cover busy/invalid multi-target progress, no
retained locks while signing/HTTP, post-permission deadline/credential no-fetch,
real phase retention on stop, stubbed lost-ack restart/delay, receipt-write rollback,
stop intent during HTTP, a late callback after competing lease invalidation, and
an immutable retained receipt conflict that blocks rather than acknowledges.

The lease-invalidation case is explicitly a competing-writer fixture, not natural expiry of the
service's 120-second synthetic test lease. Natural short-lease expiry/takeover is
separately tested in the repository increment. Stubbed response loss does not prove
live VMS replay or Fuji overlap/gas behavior. These lower-level windows are not a
new >=30-minute demonstration. No normal stack, real accounts, live provider/chain,
browser, final result, restricted deployment-role, hosted-CI or exact native-clock
equality acceptance is claimed. Parent/new-head independent reviews still apply.

Result finalization/storage is proposed separately in #276; no unagreed migration,
verification dependency, terminal transition or public DTO is implemented here.

## Retained fault-control evidence

Ten retained-source mutations fail their intended unit assertions: enabled-by-default
behavior, bypassed dispatch permission, persistence failure recast as transport
retry, post-permission local failure labelled claimed, stale observation counted
as acknowledgement, applied receipt conflict counted as acknowledgement,
missing permission-to-send stop check, identifier leakage in
aggregate logs, preleasing later work, and missing queued-pass stop guard. The
wrong-local-phase and receipt-conflict mutations also fail their real PostgreSQL
assertions. These are ten mutations/twelve fault executions, not twelve independent
regressions. Restored source passes all 25 orchestration unit tests and both
selected DB checks.

Review found the queued-stop edge after an earlier full run; that earlier snapshot's
23 unit / 405 API / 390 DB / same 390 publication-compatibility evidence is historical,
not claimed as final-source acceptance. The queued-stop source `0baf809` is also
superseded: review then found that an applied receipt conflict was incorrectly
counted as acknowledgement. A red unit test confirmed that reporting bug against
the old source; the repository's immutable hash/blocked disposition was already
correct. Source `9181eff` adds the counter fix and unit/DB regressions, bringing the
focused inventory to 25 API and 28 DB cases. Neither earlier source was activated;
no migration/client/repository change was needed for either correction.

## Exact-source verification

The retained isolated runner matches all tracked source/test/schema/migration
bytes at `9181eff`. Native Node/pnpm checks against task-owned PostgreSQL 18.6:

- 25 focused API and 28 focused DB tests pass.
- Full API/unit suite: 407 pass; full DB suite: 391 pass. Both have zero failures,
  cancellations or skips.
- Source/test types, Prisma generation and publication artifact parity, build,
  schema validation and fresh deployment of all 15 migrations pass.
- Publication compatibility reruns the same 391 DB tests: all pass, zero failures,
  cancellations or skips. Final schema drift check reports no difference.

The increment relative to dependency base `0a77375` consists of three new
source/test files and two Core documentation files. Existing client, repository,
auth/startup, SQL and schema bytes remain unchanged. The full branch relative to
main is Core-only. These are author checks, not independent review acceptance.

After every runner/control completed, the labeled task container (including all
synthetic databases), newly pulled image, disposable runner/control copies and
their private synthetic environment files were removed. Original container/image/
volume inventories were preserved; Docker Desktop was left running. Non-secret
logs, result summaries, checksums and cleanup evidence remain locally under
`agora-seal-orchestration-evidence-20261028` in the approved OpenCode temporary
directory, not committed as generated artifacts. No normal-stack credentials
were changed. Orchestration remains unpublished and inactive; #274/#275 reviews,
C04 timing evidence and #276 agreement are not closed by these author tests.
