# Inactive SEAL delivery interface and acceptance proposal — #192

26 October 2026. **Design only; selected directions below are not implemented.**
Based on #264 `dde41923895764e7100912cea92f461e794cb616`, itself stacked on
corrected #253 `9cc989e`. Scope is this Core-owned document. No executable code,
schema/migration, provider/shared contract, public DTO, sender, worker, signing
registration, configuration or runtime activation changes. Publication does not
authorize durable sender implementation or runtime activation.

## 1. Accepted boundary, selected directions and remaining gates

Accepted policy/provider qualifications:

- [#192 product decision](https://github.com/mike-k-git/agora/issues/192#issuecomment-6265657573):
  genuinely opened motions close without extending the window; late first OPEN
  creates no SEAL/result; no automatic CANCEL/reopening; operator recovery resumes
  the same SEAL, not voting or admin re-seal authority.
- [#192 provider answer](https://github.com/mike-k-git/agora/issues/192#issuecomment-6264587651):
  SEAL is idempotent; its 200 is a decision-anchor transaction hash, matching tally
  `anchored_tx`, not the result. Exact OPEN replay cannot reopen sealing/sealed.
- [#214 read qualifications](https://github.com/mike-k-git/agora/issues/214#issuecomment-6251047389):
  state is an observation, not verified commitment/results or proof old senders
  stopped. Preserve nulls and Core intent; never reconstruct OPEN from a 404.
- Approved/unmerged #223 records D1/D17 and the post-lock native confirmation
  clock/E3 direction; #210/#252/#253/#264 implementation reviews remain independent.

Eduardo selected C01–C04 in the
[#265 decision comment](https://github.com/mike-k-git/agora/pull/265#issuecomment-6416492237).
The [Core reply](https://github.com/mike-k-git/agora/pull/265#issuecomment-6418145455)
accepts those directions and proposes the simplified result-first plan below.
The ownership/checkpoints and implementation details still need independent
agreement/review; neither comment nor this update implements or activates them.

| Decision | Selected direction; remaining implementation gate |
| --- | --- |
| C01 — receipt storage | Add a new migration widening the existing `motion_commands_receipt_check` to OPEN/SEAL. Retain `provider_tx_hash` on the unique motion/type command, the existing write-once trigger and atomic receipt/completion. Do not rewrite applied migrations or use OPEN first-confirmation columns for SEAL. Validated aggregate-result storage is separate. |
| C02 — hold/local disposition | Use existing `blocked` with distinct sanitized reconciliation/operator codes, for example `seal_reconcile`; no new command-state enum. Ordinary claims skip holds. Future recovery must refuse blind requeue of reconciliation holds. Known local failure before dispatch permission returns the matching command to delayed `pending`, releasing its lease without inventing dispatch/HTTP history. Post-permission no-fetch failure preserves its actual recorded phase. |
| C03 — lock order | Dedicated SEAL claim query: motion → command → attempt. Existing OPEN claim query stays unchanged; do not widen its filter and reverse lock order. |
| C04 — budgets | Plan a joint Fuji measurement with Mikhail during the #190 production-profile run before 1 November, subject to explicit operator run authorization. Measure mixed OPEN/SEAL queueing, acknowledgement loss and delayed mining; then choose generous reviewed HTTP/lease/retry allowances. No measurement or numeric deployment profile is claimed here. |

Remaining gates: review the native fences, local attempt transitions, migration
preservation and atomicity; agree measured settings and public result/BFF ownership;
compose and independently verify the implementation. An untimed queue and one
measurement run do not establish a finite worst-case route bound.

#262 `6f2f3c7` supplies the separately published classifier/16 SEAL + 8 CANCEL fixture
consumer; #263 `95df7b1` includes the pure state planner and bounded state client.
Neither branch is composed into this design branch. #269's actual 17th SEAL case
(`500-ballot-weight-disagrees.json`, `500 ballot_weight_disagrees`, `operator`)
was independently approved at `8cb5cb2919df9d439775cf568ea938b642f7287d` but remains
unmerged at this update. Core-only adoption follow-ups for #262/#266 are local,
not published. Their strict inventories intentionally require the real fixture;
land after #269 and reverify against merged artifacts. Do not copy a competing
shared fixture into this branch. No approvals/test totals transfer between heads.

## 2. Existing implementation constraints

Source references are under `core/backend/` unless otherwise stated:

| Existing boundary | Consequence for implementation |
| --- | --- |
| `src/modules/motions/close-enqueue.ts` | Creates one pending SEAL plus journaled closing; it does not claim or dispatch. Preserve its genuine timely-OPEN and cancellation fences. |
| `src/modules/delivery/outbox.ts` claim query | Selects OPEN only and locks command rows first. Do not broaden its type filter and subsequently lock motions: that reverses motion-before-command order. Preserve OPEN/erasure behavior and tests. |
| Outbox `beginDispatch` | Checks generic lease/attempt state, not complete SEAL eligibility. SEAL needs a domain-aware, post-wait check immediately before granting dispatch permission. |
| Outbox `finishInTransaction` | Supports delivered/retry/blocked, but does not supply SEAL-specific reconciliation/recovery guards. Map the hold to `blocked` with a distinct code. Observations require an already dispatching/unresolved attempt; do not fake dispatch for claimed-only local failure. |
| `prisma/migrations/20261004110000_store_open_delivery_receipt/migration.sql` | Allows `provider_tx_hash` only for OPEN. Generic completion alone cannot atomically retain a SEAL receipt. |
| `src/modules/delivery/recovery-repository.ts` | Existing supported recovery is OPEN/erasure, not SEAL. No silent generic SEAL requeue or dashboard recovery power. |

Reusing helpers is permitted only where their verified lock/fence semantics fit.
This proposal does not request changing another service or the shared wire contract.

## 3. Proposed internal interfaces

Names below describe responsibilities, not compiled types. C01/C02 select the
receipt/command-status direction; they do not implement these repository methods.
There are no browser-supplied actor, URL/key, status, deadline or receipt fields.

```text
SealClaim = immutable { commandId, motionId, type: SEAL,
                       leaseToken, leaseExpiresAt, attemptCount }

SealClient.prepare(motionId) -> opaque PreparedSeal | LocalFailure
  Local validation/signing only; captures trusted path/credential/deadline.
  Does not emit HTTP or expose token/key material to logs/public callers.

SealClient.send(prepared) -> SealObservation
  At most one HTTP call; rechecks local time/budget before entering fetch.
  Does not authorize, retry, persist or change Core state.

SealObservation =
  anchor-receipt { txHash }
  | documented-retry { code }
  | reconcile-required { code }
  | operator-required { code }
  | transport-unknown { code }
  | not-sent { code }

SealRepository.claimNext(leaseSeconds) -> SealClaim | none
SealRepository.beginDispatch(claim, minimumRemainingSeconds) -> granted | refused
SealRepository.finishObservation(claim, observation, retryDelay?) -> Completion
SealRepository.finishLocalFailure(claim, phase, code) -> Completion

Completion = applied-disposition | stale-owner | already-recorded | conflict
```

Route `not-sent`/preparation failure to the local-disposition operation, not remote
observation completion. Implementation types should enforce that separation.
`leaseExpiresAt` is informational metadata, not permission for a JS-clock decision.
Every authoritative lease decision uses native DB time after required waits.
`phase` and `not-sent` are trusted internal facts, never caller assertions that an
uncertain HTTP operation did not happen. Once fetch is entered, even a synchronous
transport exception is conservatively transport-unknown. A late callback must not
become a second completion or escape the original captured target.

The exact worker summary shape is deferred. It must distinguish a durably retained
anchor acknowledgement from finalized results, and a stale observation from an
applied completion; never count a wire 200 as a delivered/finalized Core result.

## 4. Eligibility, locking and one-at-a-time orchestration

1. Discover a bounded ordered candidate page without holding command locks; page
   progress must pass invalid/busy earlier candidates rather than starve later work.
2. For each candidate, use a bounded transaction: acquire the motion first, then
   relevant command rows in deterministic order, then the selected attempt when
   necessary. Use an explicitly tested skip/refusal policy for busy candidates.
   Do not hold a command and then wait for its motion. All cancellation/closing
   writers must follow the same motion-first protocol for absent-row safety.
3. After waits, require the exact SEAL command to be pending, due for delivery and
   unleased or natively expired, with current `SEAL_IN_PROGRESS`, genuine timely
   confirmed OPEN/frozen evidence, immutable close already reached, and no unresolved
   cancellation metadata/request/CANCEL command or contradictory lifecycle evidence.
   SEAL_FAILED needs audited recovery first; a sender never resumes it automatically.
4. Existing valid SEAL receipt/delivered command goes to result reconciliation, not
   another send merely to recreate work. Pending command with conflicting receipt
   or history is held for inspection, not silently normalized.
5. Atomically grant one lease, increment attempt generation and insert its matching
   durable attempt. Takeover preserves older attempts/uncertainty. Claim **one**
   immediately usable item; do not pre-lease a whole batch while its first HTTP
   operation runs. Discovery does not create a lease or dispatch permission.
6. Release all DB locks; prepare/sign locally. On a known local failure before
   dispatch permission, release only the matching lease and return the command to
   delayed `pending` under current domain/ownership fences. Preserve the claimed
   attempt without a fabricated HTTP response/dispatch timestamp; do not erase a
   cancellation or newer lifecycle state when applying local disposition.
7. `beginDispatch` reacquires motion -> commands -> attempt, rechecks identity/type,
   generation, evidence, intent, lifecycle and fresh DB-clock budget, and changes
   only the matching claimed attempt to dispatching. Refusal means no HTTP.
8. Release locks, recheck the prepared credential/local deadline and issue one send.
   A narrow check-to-send race remains; no DB preflight is a remote reservation.
   No Core transaction spans signing, HTTP, chain operations or cleanup.
9. Persist the observation in a new fenced transaction, then continue with the next
   item. Persistence failure propagates; never recast it as a transport failure,
   fake acknowledgement or successful retry scheduling. Shutdown stops new claims;
   bounded waiting/abort never proves remote rollback or deletes an attempt.

Pre-dispatch local disposition must preserve the true claimed/no-dispatch history,
retire only the matching lease and record only sanitized local diagnostics. If
permission was granted but final local checks prevented fetch, preserve that phase
honestly too. Existing attempt transition guards stay intact; the implementation
must prove its chosen disposition without inventing a provider observation.
The initial policy uses delayed `pending` for known local failures, not a made-up
503. A post-permission no-fetch outcome may use that disposition only through a
phase-aware, fenced implementation that retains the recorded dispatch permission.
Contradictory lifecycle/history or stale ownership refuses the write rather than
forcing a retry. Inspect attempt guards before choosing any additional local
transition; do not weaken them merely to reuse remote-observation completion.

## 5. Wire and timing requirements

- Bodyless `POST /motions/{motionId}/seal`: omit the body and content type, not
  `{}`/null; use the unchanged shared ES256 service credential/template
  (`typ=voting-service+jwt`, `iss/sub=core`, `aud=open-seal`, `exp=issuance+240s`).
  Never send Core/user/erasure credentials. Trusted deployment config only.
- One send, redirects refused, cookies omitted, cache disabled, strict UTF-8 and
  bounded streamed response bytes. Proposed cap is 16 KiB, an internal reviewed
  implementation choice, not a new provider limit or deployed default.
- Explicit total signing/pre-send/header/body budget, with monotonic local checks
  and races bounding transports that ignore abort. Expired prepared credentials or
  insufficient remaining local budget fail before fetch. Cancel late response
  bodies without awaiting uncooperative cleanup; no late observation drives writes.
- SEAL 200 contains only `tx_hash`; validate canonical 64-character lowercase hex
  and exact shape. It has no motion ID field: request capture binds the local
  operation, but syntax alone does not prove the hash's motion/chain/result. Later
  trusted-context/matched tally/integrity checks remain necessary.
- The API's 3-second per-lock/RPC and 30-second chain-receipt limits are **not** a
  total route bound. Do not copy the ballot `3_000*(R+1)` floor or assume nonce/
  signing/queue time is bounded by one RPC. Measure the SEAL path and coordinate
  budget/margin with provider/infra owners before activation.
- In the current single-worker provider profile, all OPEN and SEAL broadcasts
  share an in-memory nonce `asyncio.Lock` with no queue-wait timeout. Each holder
  can make five RPC calls of up to 3 seconds. After that queue come the receipt
  wait of up to 30 seconds, a commitment read and motion-lock work. The component
  limits do not bound the queue or total route. P02 must measure SEAL behind
  concurrent OPEN broadcasts, not just an isolated SEAL.
- Idempotent SEAL results do not imply one broadcast: VMS commits `sealing` and
  releases the motion lock before anchoring. An overlapping retry can observe no
  mined anchor and broadcast a second transaction that reverts `AlreadyAnchored`,
  costing Fuji gas even when VMS correctly returns the original anchor hash.
  After `transport-unknown`, or takeover of an attempt that may have reached
  fetch, defer the next same-operation send by a measured VMS route duration plus
  margin relative to the earlier dispatch. The restriction must survive restart/
  takeover and fresh eligibility/lease checks; HTTP timeout or lease expiry alone
  does not permit immediate resend. Use retained dispatch evidence, never invent
  a send timestamp from completion time. Missing evidence needs an explicitly
  reviewed conservative disposition, not a silent no-send assumption.
  Spacing reduces overlap/gas waste but cannot exclude it or prove quiescence
   under an unbounded queue. It never authorizes CANCEL.
- Use one durable retry gap in existing `next_attempt_at` for exact documented
   retryable SEAL 503s and transport-unknown on the same command. Select the gap
   from measured route time plus margin; preserve their distinct diagnostics and
   uncertainty. Takeover must also enforce conservative dispatch-relative spacing
   from retained history, not reset it after restart or infer no-send from expiry.
   Missing dispatch evidence needs a reviewed conservative disposition. Do not
   apply this retry policy to authentication/integrity/operator errors, malformed
   or undocumented responses, or reconciliation holds. No numeric gap is selected.
- Initially use one generous lease and one reviewed fixed dispatch allowance via
   `minimumRemainingSeconds`, not a dynamic budget subsystem. Native post-wait
   remaining lease must **strictly exceed** that allowance, covering remaining
   preparation, bounded HTTP, DB completion wait/transaction and measured margin,
   including the permission-to-fetch gap. Verify the relationship in tests; the
   word “generous” is not a timing proof. Keep the client's total local deadline.
   Token expiry, timeout, lease expiry or abort cannot prove remote quiescence.
- No heartbeat initially. Retain current-owner/native-time fences; a generous
   lease never authorizes stale writes. A later heartbeat would require separate
   review and must not revive expired ownership or rewrite initial evidence.

## 6. Observation and durable disposition

| Observation | Required direction; no extra authority |
| --- | --- |
| Valid original/replayed SEAL 200 | Under current lease and domain fences, atomically retain matching immutable SEAL acknowledgement and command completion. Keep Core finalizing; do not choose an outcome or publish results. Same existing receipt is idempotent; differing receipt is a conflict, never replacement. |
| Exact documented SEAL 503: lock, chain_unavailable, anchoring-incomplete, insufficient-funds-in-sealing | Durable bounded backoff on the same command, preserving uncertainty/evidence. No automatic CANCEL, OPEN or arbitrary N-attempt exhaustion. Do not import OPEN's funds-to-CANCEL interpretation. |
| Transport rejection, timeout, truncated/lost response body after fetch entered | Unknown remote effect. Retain attempt uncertainty; the accepted idempotent SEAL may be retried as the same durable operation only after the restart-safe spacing requirement in §5 and fresh eligibility/lease checks. Not an immediate client resend or a ballot retry policy. |
| 409 motion is not open | Existing `blocked` with a distinct reconciliation code such as `seal_reconcile`; no blind retry or invented OPEN/CANCEL. Future recovery must refuse plain requeue and require state read plus rechecked/fenced Core intent/history. A state read alone settles neither older uncertainty nor transition authority. |
| Integrity 409, authentication/routing failures, every non-503 5xx, malformed/undocumented reply or malformed success | Existing `blocked` with a distinct sanitized operator code when current domain fences allow it; retain uncertainty, never renewed voting/admin re-seal. No automatic fresh-token resend after service 401. |
| Documented status with malformed/non-JSON error body | Fail closed; only exact documented 503 details grant ordinary retry. A status/parser class does not prove no remote effect. |
| Local validation/signing/refusal before fetch | Phase-aware local disposition: before permission, release matching lease and return to delayed `pending`; after permission, preserve the actual recorded phase and apply only under matching fences. No provider acknowledgement, invented dispatch timestamp or network retry masquerading as an observed 503. |

Completion locks motion -> command -> attempt before native ownership/lifecycle
checks. A stale sender may record only its own permitted immutable observation;
it cannot store the canonical receipt, complete/requeue/block the current job,
publish results, overwrite another generation or reopen voting. A receipt conflict
from a stale sender must not be used to block a newer owner by bypassing its fence.
Do not add a new store of late/stale receipt hashes initially. Preserve older
attempt history and any already-required permitted observations; this simplification
does not delete evidence or authorize an unfenced canonical receipt.

The reconciliation hold must survive restart and **be excluded from ordinary SEAL
claims** using existing `blocked` and a distinct reconciliation code. No new
command-state enum or hold table is selected. Generic/operator recovery must not
requeue that code blindly; the existing CLI remains unsupported for SEAL until
explicitly implemented and reviewed. Do not map the hold to retry or delivered.
If an invalid observation cannot safely apply under current domain
fences, retain permitted attempt evidence and surface a fixed inspection outcome
without changing newer lifecycle state. No absent receipt/history gets backfilled
from `completed_at`, generic provider state, an explorer URL or retry count.

Logs contain aggregates and approved diagnostic codes only: no JWT/private key,
lease token/prepared credential,
raw errors, SQL/connection details, ballot/receipt/tally bodies or user identity.
If opaque command IDs are proposed for local diagnostics, agree their retention
boundary first rather than exporting them automatically to a pipeline.

## 7. Acceptance matrix — planned, not executed

| ID | Scenario | Required retained evidence |
| --- | --- | --- |
| S01 | Actual SEAL fixtures, exact inventory/metadata and body omission | Direct consumer/provider class parity, unchanged original/replay receipt-only success. Require the 17-case set after #269 lands; no synthetic fixture replacements or silent skips. |
| S02 | Reviewed #256 amendment in #269 | Consume the actual `500-ballot-weight-disagrees` fixture as operator, never retry/CANCEL; pin literal status/body and sanitized classification. Reverify against merged provider artifacts; local Core follow-ups are not publication. |
| S03 | Request signing/path/bytes | Exact shared service template with synthetic key verification; trusted captured UUID, zero body bytes, no cookie/content type, redirect refusal. |
| S04 | Bad target, URL/key/clock/signing | No fetch; fixed safe diagnostic, true local disposition without fake remote history. |
| S05 | Stalled signing/pre-send/headers/body, ignored abort and late headers | One total deadline, no late send/promotion, bounded cancellation; token/budget rechecked at send. |
| S06 | Oversized complete valid JSON, chunked/invalid UTF-8, malformed/wrong-shaped success | Refusal without unbounded buffering or substituted empty acknowledgement; receipt is never a result. |
| S07 | Every documented SEAL 503 and malformed/unknown non-lock 503 | Exact classes; same-command durable backoff only for accepted retries, no funds-to-CANCEL leak. |
| S08 | 401 invalid_token, routing/integrity 409/5xx, plain-text 500 | No automatic credential resend, body leak or accidental retry; SEAL error policy differs from ballots. |
| S09 | Resettable transport failure after provider commit/ack loss | Real idempotent provider replay returns the same anchor; Core retains uncertainty and original command identity. |
| D01 | Due-time/timely-OPEN/snapshot/stop-evidence eligibility | Actual #264 enqueue to claim to permission; missing/late/unknown/requeued opening refuses. No first late OPEN creates a SEAL. |
| D02 | Two claimers, busy first candidate, invalid earlier candidate | One matching attempt owner; bounded skip/progress; later valid motion advances; no batch pre-leasing. |
| D03 | Motion/command/attempt waits cross expiry or change domain state | Post-wait native checks reject stale/under-budget ownership; correct lock order and bounded waits. |
| D04 | Cancellation intent/generation changes after claim or before permission | No send; no absent-row/FK shortcut; evidence preserved. Test protocol without claiming a public admin-cancel API exists. |
| D05 | Permission-to-fetch cancellation/shutdown/clock pause | Honest distinction between no-fetch and possible dispatch; no new claim/send after stop, no remote-quiescence claim. |
| D06 | Lease takeover with older in-flight callback | Older attempt evidence retained; measured retry-spacing eligibility survives restart/takeover after possible fetch, with no premature resend or invented send timestamp. Canonical receipt/job/newer status unchanged by stale response, including conflict/error callbacks. Delay is not proof of quiescence. |
| D07 | Lease/allowance equality, expired owner, native budget floor | No revival, post-wait strict remaining budget using the fixed reviewed allowance; claim metadata/JS clock not authoritative. No heartbeat initially. |
| D08 | Local failure before and after dispatch permission | Matching pre-permission lease released to delayed pending with claimed history retained; post-permission no-fetch preserves its recorded phase. No fabricated response or weakened attempt guard; fenced disposition is restart-safe. |
| D09 | Receipt insertion/command completion/observation failure or crash | Atomic rollback, no half-delivered receipt; original pending operation survives for fenced takeover. |
| D10 | Same receipt replay/concurrent completion versus different receipt | Idempotence or durable conflict; immutable evidence never replaced; no terminal result inferred. |
| D11 | SEAL 409 reconcile hold, crash/restart, generic state read | Existing blocked plus distinct reconcile/operator codes; hold excluded from claims and plain recovery requeue. No blind replay/reopen; state does not verify expected commitment or authorize a write. |
| D12 | Provider sealed, receipt persisted, tally unavailable/integrity failure | Keep result pending/operator handling as appropriate; no reseal merely to recreate work or fabricate zero tally. |
| D13 | Operator-blocked work and attempted admin/generic recovery | Existing CLI still refuses unsupported SEAL; future audited recovery retains same command/evidence, never voting. |
| D14 | Genuine timely OPEN acceptance followed by post-close commit (E3), older exact OPEN replay | Normal closing remains possible; provider sealing/sealed cannot reopen; cancellation uncertainty rules remain intact. |
| M01 | New OPEN/SEAL receipt-constraint migration, fresh and populated upgrade | Existing write-once trigger unchanged; OPEN confirmation fields stay OPEN-only. Preserve immutable command/motion binding, legacy rows, failure/lock rollback; no invented receipt, rewritten applied migration or new hold enum. |
| M02 | Existing OPEN/erasure workers, claims, fencing and recovery | Full regressions; no silent generic type widening, changed token profile or cross-kind completion. |
| P01 | No raw secrets/evidence in logs and no runtime importer | Real logger/error sentinel checks; disabled runOnce/start makes no claims/sends; enabled manual passes are single-flight; no route/signer activation. |
| P02 | Provider/PostgreSQL/chain contention and acknowledgement loss | Measure SEAL queued behind concurrent OPEN broadcasts on the shared nonce lock, delayed mining, ack loss and takeover/retry spacing; observe possible second reverting broadcast/gas cost despite the same returned hash. Retain timeout/lease margins, actual replay and state/tally match. Auto-mining Anvil or stubbed transports alone do not establish Fuji overlap behavior or a finite queue bound. |
| P03 | Normal and isolated-publication DB suites plus types/build/validation/drift | Core checks at exact composed head, preserving named historical baselines and schema parity. |

Planned negative controls: accidental generic SEAL claims, reversed lock order,
removed stop/evidence/lease checks, transaction-start clocks, forged no-send
acknowledgement, stale-owner receipt overwrite, ignored reconciliation hold,
SEAL-200-to-result promotion, automatic service-token resend, funds-to-CANCEL,
unbounded body/redirect following, expired-owner revival and lost restart-safe retry
spacing after possible dispatch. Each must fail at its
intended assertion in a disposable copy; none is claimed to pass here.

### Before-freeze priorities and deferred work

Evaluation target: a synthetic motion opens, accepts votes, seals and displays a
**validated result**, not merely a successful transport call. Reuse retained tests
and combine related DB scenarios; 28 IDs are not 28 new independent projects.
All remain acceptance requirements where applicable at the composed boundary;
this design update does not claim any new execution or waive a prerequisite.

- Baseline proposed by Eduardo: S01/S03/S07, D01/D02/D09–D11, M01/M02, P01/P03.
  S02 must use actual #269 artifacts, not a proposed error shape.
- Also retain before synthetic activation: S04–S06/S08 malformed/auth/deadline
  handling; D03–D05 native post-wait eligibility/cancellation/permission ordering;
  D06–D08 takeover, equality and honest local history; D12 no result without
  matching tally evidence; D14 timely acceptance/post-close commit and older OPEN
  safety. S09/P02 cover real replay, acknowledgement loss and mixed-queue timing;
  separate local deterministic evidence from the authorized Fuji measurement.
- D13 before freeze proves no generic/admin SEAL recovery bypass. A complete new
  operator recovery CLI is deferred; held SEAL work is explicitly unsupported
  until a separately reviewed audited recovery path exists.
- Initially omit heartbeat, a new stale-receipt-hash store and new command-state
  enums. Do not omit receipt atomicity, migration preservation, authorization,
  integrity, native fences, older-attempt history or secret-safe logging.
- Real-user retention/restore controls and launch hardening stay separately tracked
  under #204 and `DATA_RETENTION.md`. Test accounts only through evaluation; this
  narrower target does not authorize real-user launch or weaken privacy boundaries.

## 8. Result-first ownership, review order and implementation slices

Proposed ownership from the Core reply: **Matthias/Core builds Slice A and Slice B**
with independent review. Eduardo reviews Core/infrastructure boundaries; Mikhail
owns provider/chain acceptance and joint timing measurements. Oleksandr owns the
frontend/BFF result and receipt adapters/screens; his envelope/dependency agreement
is still required. Core parser completion alone cannot put results on screen.
These are proposed handoffs/checkpoints, not new assignments accepted by silence.

### Review order

1. Canonical prerequisites: #251 → #252 → #253 → #264, incorporating #210 through
   #252. Review their exact implementation heads independently; #264 has a later
   cross-check follow-up than this document's named base. Resolve overlapping
   #159/#233 predecessors explicitly instead of merging duplicate foundations.
   #223 records accepted closing policy, not a reason to reopen the policy debate.
2. Review #262 + #266 together as a classifier/transport bundle, retaining separate
   commits and named-head evidence. #262 succeeds overlapping #238; choose one
   merge path. #263 supplies state observations and #268 the strict tally parser;
   neither read implements finalization. Rebase/reverify on the accepted parent
   stack. Actual #269 is independently approved; merge its provider amendment
   before publishing/landing the 17-case consumer adoption. This document does not
   move that fixture or the local follow-up commits into the design branch.
3. Review selected C01–C04 and the simplified interfaces/fences before composing
   Slice A. No transport approval implicitly approves storage or orchestration.
   Shared-contract changes still require linked agreement, provider/consumer tests
   and an explicit compatibility/rollout plan; none is introduced here.

### Slice A — durable SEAL, initially inactive

New receipt-constraint migration; motion-first claim/dispatch/completion; atomic
immutable receipt retention and fenced command completion; delayed pending versus
blocked dispositions; one durable retry gap and no heartbeat initially. Compose
the existing enqueue/client rather than rewrite them. Preserve OPEN/erasure and
attempt guards, native-time checks, single-flight one-at-a-time orchestration,
crash/takeover behavior and no transaction spanning HTTP. Guarded CANCEL remains
separate; do not claim an unavailable public cancellation/recovery route.

### Slice B — validated result and visible read path

Core supplies a bounded authenticated tally read and validates the response against
the captured motion, frozen policy/units and retained SEAL receipt, including
decision/digest/signature integrity. Atomically persist the validated aggregate
result with the terminal transition. #268 is a prerequisite parser, not this
finalizer. Tally unavailability/integrity failure leaves finalization pending or
blocked as appropriate: never fabricate zero, derive an outcome from SEAL 200 or
re-seal just to recreate work. Result storage is distinct from anchor receipts.

Agree scoped result reads and BFF/frontend composition with Oleksandr in parallel,
including #193 receipt-verifier criteria. A scoped adapter/DTO contract and any
additional wire requirement need their own owner agreement, not invention in an
internal sender document. Cross-service, browser, authorization/privacy and
deployment rehearsal checks are needed before claiming a visible evaluated flow.

### Contingent checkpoints — not delivery promises

| Proposed date | Checkpoint and dependency |
| --- | --- |
| 26 October | Settle narrowed scope, owner handoffs and exact-head review queue. |
| 27–28 October | Slice A implementation/review and relevant migration/DB checks, contingent on prerequisites. |
| 29–30 October | Slice B and scoped BFF/frontend integration, contingent on agreed interfaces and accepted evidence. |
| 31 October | Composed synthetic rehearsal, authorized joint Fuji measurements and fixes before the 1 November code freeze. |
| 4 November | Evaluation target communicated by Eduardo; not evidence that the flow already works. |

Report review/integration slippage at each checkpoint; do not weaken integrity or
claim an unrun demonstration to meet a date. A fresh-motion run retains its actual
at-least-30-minute window; never extend it. The #190 Fuji measurement requires
explicit operator authorization, trusted deployment context and synthetic data;
this document starts no public route, worker, signer or network run.

This remains the detailed sender design; [#267](https://github.com/mike-k-git/agora/pull/267)
is the integration acceptance plan/owner handoff, not another sender design.
Keep decision answers on #192/#265. Remaining review asks concern implementation
fences, measurement settings and public adapters, not reopening selected C01–C03.
Do not repeat unchanged review requests or transfer approval by publication.

## Verification of this preparation

Source/contract inspection and document-only whitespace/scope/reference checks pass:
28 unique matrix IDs, C01–C04 rows and balanced code fences. Named-base source references,
16/8 committed fixture inventories, exact service-template/bodyless metadata and
existing OPEN-only receipt constraint remain unchanged in this branch. The actual
17th provider fixture is read from reviewed #269, not copied into this tree.
Reconcile C01–C04, local phase distinctions, fixed allowance/retry spacing, no
heartbeat/stale-hash store initially, essential/deferred tests and result-first
ownership/checkpoints against both linked #265 comments. Selected design choices
are not executed migrations, implemented guards or measured numeric budgets.
**No new executable tests, DB migration/drift checks, provider/chain runs, browser,
hosted-CI or deployment checks** are claimed. Earlier #262/#263/#264 evidence belongs
to those exact heads, not this sender proposal. No services or synthetic test
resources are created by this preparation; hosted smoke remains disabled.
