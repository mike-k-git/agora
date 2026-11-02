# Late OPEN and automatic closing — #192 agreed direction

**Product direction agreed October 19, with clock/local-abort decisions adopted
October 22 on #210; persistence/recovery implementation acceptance pending.**
This note supersedes the earlier
proposal to park SEAL for an unresolved OPEN and turn a late first confirmation
into a result. This package now proposes the matching shared RFC D1/D17/R1/glossary
amendment; it changes no runtime, schema or VMS contract.

## Authority and boundaries

- [Original A–D request](https://github.com/mike-k-git/agora/issues/192#issuecomment-6261555141)
  and subsequent Mikhail/Eduardo replies on [#192](https://github.com/mike-k-git/agora/issues/192).
- [#189](https://github.com/mike-k-git/agora/issues/189) records late OPEN as an
  operational error; [#188](https://github.com/mike-k-git/agora/issues/188) fixes
  the minimum scheduled voting duration at 30 minutes, with longer windows allowed.
- [#210 provider review](https://github.com/mike-k-git/agora/pull/210#issuecomment-6248862181):
  VMS stores no deadline. Core owns scheduling and action admission.
- Accepted response classes on #211/#212/#214. #161's VMS tests merged through
  #232 on 21/10: cast/withdraw check expiry after the motion lock at exp+29.5s
  and exp+30.5s. That provider gate is met; Core signer registration remains
  inactive. #205 and deployment timing/clock acceptance remain separate.
- Eduardo requests matching D1/D17 text under #184; #220 deliberately excludes
  that amendment. After its merge, #223 now carries the shared RFC patch, marked
  "decided 19/10, not built yet". It is not runtime acceptance or a merged RFC claim.
- [Eduardo's October 20 display clarification](https://github.com/mike-k-git/agora/pull/223#issuecomment-6287985325)
  accepts the temporary pre-cancellation display gap for evaluation, with prompt
  operator cancellation under #190/#186 rather than a new public field.
- [October 22 Core decisions and first slice](https://github.com/mike-k-git/agora/pull/210#issuecomment-6338218766)
  adopt the post-lock DB acceptance clock/E3, write-once confirmation direction,
  no-dispatch local abort and motion-targeted audited `cancel-motion`.
- [October 22 RFC review](https://github.com/mike-k-git/agora/pull/223#issuecomment-6338696690)
  requests this alignment, cancellation notices and explicit operator monitoring.

Existing authentication and synthetic accounts support the motion critical path.
Enhanced login #219 is parallel. No OAuth, abstention, bylaw or proposal work is
introduced. Notifications remain required later under #194/#201.

## 1. Fixed deadlines, availability and finality

- Never extend `closesAt` for delay, downtime, funding or retry backoff. The
  30-minute minimum is `closesAt - opensAt`, not 30 usable minutes after OPEN
  confirmation and not a minimum publication reading delay.
- Core refuses cast/withdraw at the existing signer's conservative effective
  deadline, including its fractional-second tail, independent of scheduler
  progress/status. The due close job uses stored `closesAt`. Browser countdowns
  and status alone are not security checks. VMS's post-lock token enforcement
  is covered by merged #161/#232 tests; deployment acceptance remains necessary.
   There is no strict physical commit-at-deadline guarantee or remote stored deadline.
- Votable OPEN requires confirmed success, active-account/frozen-unit authority,
  a live window and no cancellation/closing intent. Do not expose credentials to
  the browser. Pending or operator-blocked closing never reopens voting.
- A normal motion is shown as finalising after close. SEAL 200 is an anchor
  receipt, not the validated outcome; results appear only after accepted tally
  evidence is persisted. Between close and operator cancellation, the frontend
  cannot distinguish a never-opened motion from one genuinely finalising. It may
  therefore show "Finalising results" for the never-opened motion too. This gap
  is explicitly accepted for evaluation; the operator must cancel promptly under
  #190/#186, subject to the existing safety fences. That display is not evidence
  of SEAL or a result and does not authorise either. After cancellation completes,
  use the ordinary cancelled display with no result. No special label or new DTO
  field is needed. Internal failure evidence remains operational; do not fabricate
  a result or retain finalising after cancellation.

## 2. First OPEN confirmation and late outcomes

| Durable state/evidence | Agreed direction |
| --- | --- |
| First confirmed OPEN before close | Make OPEN available only for the remaining live window. If less than 30 minutes remain, warn the admin; do not extend the window. Admin may cancel before close and before SEAL intent, or create a replacement motion. |
| Confirmed before close; now due; no CANCEL intent | Atomically journal `OPEN -> SEAL_IN_PROGRESS` and enqueue one SEAL. |
| Unresolved prepared OPEN when close arrives | No parked SEAL. Preserve the original roster/command/attempt uncertainty and discoverable operational condition. Record any later verified success; do not freeze a replacement roster or manufacture a result. |
| First OPEN confirmation at or after close | Persist the verified receipt under the current fence, retain a non-votable operational-error condition and stop the normal opening/result path. No automatic SEAL or result. Until InfraOperator cancellation completes, the frontend may show "Finalising results": it cannot distinguish this case from genuine finalisation. This gap is accepted for evaluation; cancel promptly under #190/#186 without bypassing safety fences. After cancellation, show ordinary cancellation with no result; no new label/DTO field. |
| Expired before any roster/OPEN preparation | Do not fabricate a late roster, result, no-quorum decision or admin request. Retain operator-required local cancellation. The same accepted pre-cancellation "Finalising results" gap applies; cancel promptly under #190/#186. After completion show ordinary cancellation, without a special label/DTO or result. |
| Exact replay of an OPEN already confirmed before close | Preserve the original confirmation/history. Response arrival after close alone does not reclassify the motion as never-opened or suppress its legitimate closing/results. |

The earlier two-update `PUBLISHED -> OPEN -> SEAL_IN_PROGRESS` late-success
proposal is withdrawn. Do not implement it from the original #192 request.

The clock predicate is adopted on #210: sample actual database time after the
required locks and completion checks. A first accepted confirmation strictly
before `closesAt` is timely; equality or later is late. E3 (timely sample followed
by commit after close) remains on normal closing. This logical acceptance clock
does not promise physical commit time or usable voting time. Provider response,
client, dispatch and replay times cannot replace it; never backdate a journal row.
Store the first accepted time/classification write-once, separately from mutable
`completed_at`; two OPEN-command columns are the accepted starting direction,
not an implemented migration. Preserve a genuine earlier confirmation on replay.

No new public error/status enum is selected here. Persisted operational evidence,
catalog projection, sweeper discovery and eligible recovery transitions need a
focused schema/DTO review. Bare legacy OPEN without reliable confirmation time
must not be guessed into either successful voting or never-opened cancellation.

Exact OPEN replay on sealing/sealed VMS returns the stored roster-anchor `tx_hash`
(not the roster root) and cannot
reopen it; Mikhail adds provider tests under #212. This establishes idempotent
postconditions, not old-sender quiescence. Replaying OPEN cannot repair a lost
chain anchor. Unknown attempts, timeouts, expired leases and BLOCKED commands do
not prove remote work stopped. Retain the accepted #132 older-OPEN cancellation
guard; never use the new operator direction as permission to bypass it.

## 3. Admin CANCEL versus automatic close

- Recheck authority/state and fresh DB time under the motion lock. Admin CANCEL
  requires PUBLISHED/OPEN, time strictly before `closesAt`, and no SEAL intent.
  At/after close, stale OPEN metadata grants no cancellation right.
- A valid earlier CANCEL intent owns that path; the timer does not enqueue a
  competing SEAL. Preserve the write-once reason/request time/actor triple.
- A SEAL intent prevents later admin CANCEL even before delivery. Operator-blocked
  sealing does not reopen admin cancellation or voting.
- Local cancellation requires proof that no OPEN attempt ever reached
  `dispatching`, not that no roster was prepared. It must block all later sends,
  including already-claimed workers. Once dispatch may have happened, retain all
  older-attempt ambiguity checks; later insufficient funds settles only itself.
- CANCEL 204 records actual cancellation; sealing/sealed 409 rejects the command
  and requires lifecycle/result reconciliation, not blind CANCEL retry. Preserve
  the request triple and record separate durable resolution evidence so rejected
  intent cannot permanently block accepted finalisation. Do not mark rejection
  delivered, clear metadata, or infer success from enum rank/creation time.

### Agreed operator-cancellation direction; implementation pending

Product permits InfraOperator cancellation of never-opened technical failures
after the deadline, not ordinary admin cancellation and not automatic CANCEL.
The existing Core recovery CLI supports OPEN/erasure, not this workflow. Existing
cancellation metadata requires an actual Core-user request actor while PUBLISHED/
OPEN; an InfraOperator is not that actor. Do not invent a user UUID, overwrite
metadata, backdate a request or weaken I1 to make the operation fit.

Eduardo selected a new audited command in the existing recovery CLI pattern:
request ID, reason code, expected-state fence and immutable audit record. The
terminal mapping is existing `CANCELLED_BY_ADMIN` (legacy enum name), with no
fake admin user, new frontend status or rewriting of admin request fields.
The new action is `cancel-motion`. Complete locally only when no OPEN attempt
ever reached `dispatching`, whether jobless or prepared-but-never-sent. Prove this
under locks and durably inhibit every subsequent send, including an already-claimed
worker. Missing/legacy evidence is not proof of no dispatch.

Once dispatch may have happened, use the original OPEN/CANCEL history. A verified
OPEN success permits fenced CANCEL; an already-cancelled outcome reconciles
without another CANCEL. Conflict/operator outcomes stop for review; retry remains
unresolved. Retry-or-cancel permits CANCEL only without older unresolved attempts.
401, lease expiry, BLOCKED and generic state reads prove no sender quiescence.
The first #210 slice records a CANCEL command for the future sender; it does not
implement that sender. These are agreed rules, not current CLI capabilities.

Core's proposed journal attribution is explicit NULL for both CLI-local and
worker-driven completion; the CLI audit carries trusted InfraOperator execution
identity, reason and request ID. Do not put that identity into the Core-user FK.
The audit/intent-to-motion link, expected-state contract and commit fences still
require schema/implementation review under I1/D1.
Separate proven no-dispatch local completion from remote cancellation. Retain original
OPEN proof and attempt history. Contradictory commands/provider sealing require
inspection/reconciliation, not a forced CANCEL or invented outcome.
After CANCEL 204, older senders cannot reopen VMS voting. An already-in-flight
anchor may still land; recording its proof must not reopen Core voting either.
Residents still require a cancellation notice with the reason under D14/#194.
Operator attribution/reason comes from its trusted audit, never invented admin
request metadata. Notice delivery is not implemented by this policy amendment.

## 4. SEAL evidence and result finalisation (normal opened motions)

- Claim SEAL only for accepted pre-close OPEN confirmation, committed closing
  intent and resolved CANCEL ordering. Persist dispatch permission before HTTP.
- Validated SEAL 200 gives an immutable decision anchor hash. Store receipt and
  delivered command under the current fence atomically. Deliberately extend the
  existing OPEN-only receipt constraint without weakening immutability.
- Delivered SEAL without aggregate result is a restart-safe discovery predicate.
  Fetch tally outside locks; a crash after receipt persistence cannot strand it
  or require resealing just to reconstruct a job.
- Validate identity/version, exact decimal strings, frozen roster/policy and
  matching SEAL/tally `anchored_tx`; preserve signed evidence without lossy
  conversion. VMS verifies its stored signature on reads. Shape/hash matching
  is not independent chain verification or proof of counting correctness.
- Atomically persist immutable aggregate evidence plus terminal status/journal:
  `passed -> CLOSED_YES`, `failed -> CLOSED_NO`, `no_quorum -> CANCELLED_NO_QUORUM`.
  Never apply this mapping to the never-opened technical-error path.
- Exact/concurrent finalisation agrees with existing evidence or stops on
  contradiction. No ballot copy, per-unit choice, submitter identity or bylaw
  mutation. Organisation-wide result access grants no receipt authority.

After SEAL 200 VMS has committed Decision/sealed. An unavailable tally is not an
expected post-SEAL not-sealed response: distinguish transport failures from
401/404/500 or contradictory observations. Preserve proof and reconcile; do not
invent results or automatically recreate provider history.

## 5. D17 direction and operational safety

| Observation | Policy |
| --- | --- |
| Transport interruption or documented SEAL 503, including funds | Preserve uncertainty; bounded backoff/retry, no automatic CANCEL or reopening. |
| `409 motion is not open` | Stop blind SEAL retry; validated lifecycle/history reconciliation under #214. No blind OPEN recreation. |
| 401, unexpected 404, lost/diverged/conflicting anchor, every 500, malformed success | Operator-required; preserve proof/history, no automatic re-anchor/repair. |
| SEAL receipt saved, tally transport failure | Retain receipt and closing state; retry result reconciliation rather than reset/reseal merely to recreate work. |
| Tally integrity failure or contradiction | Operator-blocked finalisation with retained evidence; no fabricated result. |

No arbitrary N-attempt exhaustion rule proves remote quiescence. `SEAL_FAILED`
means operator-blocked closing/finalisation, even when a receipt exists; it does
not prove anchoring failed. Audited InfraOperator recovery resumes the same SEAL/
result evidence and closing path, never votable OPEN. Organisation admins have
no re-seal/reset powers. Alerts do not change these safety rules.

Under #190/#186 the infra operator checks the age of motions awaiting SEAL or
result reconciliation, including retryable insufficient-funds cases. The runbook
must specify the check cadence and overdue-alert threshold; neither a numeric
threshold nor automated monitoring is claimed here. A long-running "Finalising
results" display must trigger operator attention, not a new cancellation or
re-seal power. Discovery/condition events remain later work than #210's first slice.

Motion-before-command lock ordering, fresh DB clocks after waits, stable unique
command identities, lease fencing and atomic journal/evidence/command changes
apply throughout. All signing/HTTP stays outside these transactions. Eligibility
must agree between claim, dispatch and recovery; do not add a motion-after-command
lock to an existing command-only claim path.

## 6. Acceptance / remaining owner gates

- First OPEN success before/at/after close; warning with <30 minutes left; replay
  of genuinely pre-close confirmation after close; stale/ambiguous completions;
  E3 timely post-lock sample with post-close commit stays normal-close.
- Never-prepared and late-confirmed cases produce no SEAL/result; technical-error
  discovery survives restart without starvation; operator cancellation preserves
  immutable reason/actor/proof boundaries and all older-attempt safeguards.
- Prepared-but-never-dispatched and jobless local aborts block every later send,
  including claimed workers; any possibly dispatched attempt uses the guarded
  remote route. Missing provenance never silently authorises local cancellation.
- Before that cancellation completes, the accepted evaluation display may be
  "Finalising results" despite no legitimate result path. Verify prompt operator
  handling and ordinary cancelled/no-result display after completion. This is
  presentation acceptance, not a new DTO or implemented recovery capability.
- Deadline refusal with stopped/delayed schedulers, equality/fractional seconds
  and token expiry after provider lock waits (VMS coverage met by #161/#232;
  Core integration/registration remains inactive).
- Both CANCEL/close lock orders, response loss, lease takeover, older unresolved
  OPEN followed by insufficient funds, and provider sealing conflicts.
- SEAL replay/response loss, pre/post-sealing 503 failures, saved receipt followed
  by failed tally/crash, concurrent finalisation and audited operator recovery.
- No admin-view choice or other-unit receipt disclosure. Eduardo confirms that
  a person with admin plus resident rights can use their separate frozen-unit
  resident receipt authority. Core/BFF role-context enforcement remains reviewed
  implementation work, not trust in a client-supplied panel flag.
- No per-unit ballot/participation read exposes another unit's record, before or
  after seal. Organisation-wide post-seal aggregates can still permit inference
  (D19); no pre-seal tally/turnout. Personal notifications are recipient-filtered,
  not broadcast to every organisation subscriber.
- D1/D17, R1 and glossary amendments reviewed with #184/#220; public presentation
  and persistence transitions reviewed before activation. Provider-first fixtures
  #211/#212/#214 and deployment/clock/#205 gates remain.

Eduardo requests landing shared D1/D17/R1 text after #220 merges, marked
"decided 19/10, not built yet", without waiting for runtime implementation.
#220/#221 have merged; #223 proposes that shared patch. The RFC is the canonical
shared decision text; this note retains evidence details, not a second amendment
copy. The patch still needs owner review/merge;
it is not already landed or implemented.
#224's erased-owner electorate change is deferred beyond evaluation. Existing
D11 ends memberships; if no active owner remains, the unit is inactive for future
rosters. An already-frozen electorate and its proofs stay unchanged.

No new application tests establish this policy: it is unimplemented. Existing
#210 scheduled preparation and #191 ballot admission remain disabled candidates;
their prior test evidence does not establish the revised late-OPEN behaviour.
