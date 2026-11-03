# First OPEN confirmation and never-opened recovery — #189/#192/#210

**Historical design baseline, superseded for the agreed first slice by
[open-confirmation-first-slice.md](open-confirmation-first-slice.md).** Core adopted
the clock/E3, two-column starting direction, no-dispatch abort and linkage on
[22 October](https://github.com/mike-k-git/agora/pull/210#issuecomment-6338218766).
The sections below preserve the earlier broader proposal and E1–E18 review matrix;
their pending-decision/implementation statements describe that earlier baseline,
not the current first-slice implementation or its test results. In particular,
condition events/discovery, a separate proof table and real-data legacy rollout
are not part of this first slice.

Original baseline: #210
`b39ffba`, reconciled with main `1561650`. This changes no production SQL,
Prisma representation, DTO, dispatch, completion, CLI or runtime registration.
It does not make the current delivery path safe to activate under the new policy.

Policy references: [#192 owner decisions](https://github.com/mike-k-git/agora/issues/192),
[#223 shared amendment at 7b5c059](https://github.com/mike-k-git/agora/pull/223#issuecomment-6326551963),
and [#210 provider review](https://github.com/mike-k-git/agora/pull/210#issuecomment-6248862181).
#223 is proposed shared text, not merged or runtime acceptance. First confirmation
at/after close means receipt retained, no SEAL/result, explicit operator cancellation.
Genuine pre-close confirmation replay is not reclassified by later arrival.

### Provider answers received — 21 October, 21:05 UTC

Mikhail's [review of b35d23b](https://github.com/mike-k-git/agora/pull/210#pullrequestreview-5606223966)
accepts the logical DB acceptance sample (including E3), the local-abort direction
for proven never-dispatched preparation, and the response-class predicates for
expired OPEN reconciliation/CANCEL below. VMS needs no change for this design;
proof/condition/intent/audit representation is Core's schema decision. This is
explicit **provider-boundary acceptance**, not Core schema/product/consumer or
deployment approval, and not passing implementation evidence. The remaining
Core questions are narrowed in section 6 rather than re-requesting these answers.

## 1. What existing fields prove — and do not prove

| Existing evidence | Limit |
| --- | --- |
| Frozen roster / OPEN command | Preparation and intended operation, not provider confirmation or a live voting interval. |
| Immutable `motion_commands.provider_tx_hash` | Validated receipt retained by a fenced completion; no first-confirmation timestamp. Only OPEN receipts are currently allowed. |
| `motion_commands.completed_at` | Mutable delivery bookkeeping: requeue clears it, later completion writes a new value. Not immutable first-confirmation evidence. |
| `delivery_attempts.observed_at` / outcome | Observation can be retained even when the expired/stale completion fence rejects domain writes. It can also describe failure, not success. |
| Status journal / `motions.updated_at` | Actual status history/update metadata, not a versioned same-command successful-confirmation proof. Do not infer confirmation from arbitrary legacy OPEN rows or backdate new history. |
| Expired lease / BLOCKED job / later insufficient funds | None proves all older OPEN senders stopped; insufficient funds settles only that request. |
| Generic VMS state / `on_chain` | A lifecycle/slot observation, not a settled older-attempt history or proof of the expected commitment. |

Current `delivery-repository.ts::applyResult` reads no `closes_at`; a fenced success
can promote PUBLISHED to OPEN regardless of deadline. A CANCEL command suppresses
that promotion, but there is no separate operator intent or confirmation predicate.
`outbox.ts::finishInTransaction` records the attempt observation before checking the
current command lease; `onApplied` runs only for accepted completion. Keep that
distinction. A raw observed success must not become voting authority after restart.

The due-preparation query deliberately excludes expired motions. The current
recovery list discovers blocked OPEN jobs, not expired motions without a command
or delivered late receipts. Existing CLI actions are requeue/replay-erasure; they
never change a motion. There is no motion-cancellation recovery command today.

## 2. Proposed immutable confirmation evidence

Prefer a separate append-only version-1 proof linked to the existing OPEN command,
instead of overloading its mutable completion time. Names below are review labels,
not a selected migration or new public API:

| Proposed field / constraint | Meaning |
| --- | --- |
| Motion + OPEN command identity | One first-confirmation record per motion/OPEN command; constrain type and same-motion association, not independent FKs permitting mismatches. |
| Accepted attempt identity | Same-command, nonlegacy dispatched attempt whose current fenced completion accepted the receipt; no actor-supplied claim of provenance. |
| `confirmed_at` | Actual DB acceptance sample after required locks/fence checks, never provider/client/dispatch time or a supplied historical timestamp. |
| Bound `closes_at` | Exact persisted deadline at acceptance, with SQL precision and immutability/matching checks. Not a mutable deadline copied later. |
| Admission decision + version | Whether this completion admitted voting, was too late or was suppressed by an existing stop intent. Before-close time alone cannot override CANCEL/SEAL/operator intent. |
| Receipt binding | Reference the already-immutable command receipt; do not create an independently editable second hash. Receipt/evidence must commit together. |

**Logical acceptance clock: accepted by VMS; Core review remains.** Core proposes the logical DB acceptance
point of the fenced completion: one fresh DB time used for both lease/deadline
admission and immutable evidence, after motion -> command -> relevant attempt/intent
locks. Confirmation is not the provider's transaction/block time or when JS first
received the HTTP headers. A response before close that waits for locks past close
is late. A rejected/stale callback cannot write this proof or grant admission.

This is not physical commit-time evidence or a guarantee that a user had time to
read/cast before close. A transaction can commit after its DB acceptance sample.
VMS accepts E3: a valid pre-close acceptance sample followed by commit after
close stays on the normal closing path, without claiming any usable voting time.
The existing signer cap and VMS post-motion-lock expiry check prevent a later
cast from obtaining extra time; #161's provider coverage merged through #232.
That provider gate is met, while Core signer registration remains inactive.
Core proposes retaining that interpretation. If a stronger visibility/commit-before-
close requirement is requested, it needs a different reviewed protocol; neither
`clock_timestamp()` nor reconstructed history proves it. Test delays both before
and after the sample. Never backdate evidence or substitute a provider timestamp.

A shared completion primitive must make the acceptance sample, fence and evidence
atomic. The current several independent clock samples are not already that seam.
The status journal still records the actual transition timestamp; it is not
rewritten to equal an earlier receipt observation. Same-connection settings, if
used for construction, would guard misuse, not authenticate a DB owner.

### First success / replay transitions

| Under-lock facts | Proposed result |
| --- | --- |
| Valid first receipt, current fence, PUBLISHED, acceptance < close, no stop intent | Atomically retain receipt/proof, deliver command and journal PUBLISHED -> OPEN. Admission still requires active/frozen authority and current deadline per action. |
| First receipt at/after close, current fence, PUBLISHED | Retain receipt/proof and delivered OPEN bookkeeping, keep Core PUBLISHED/non-votable with a late-confirmation operational condition. No temporary OPEN journal, SEAL, result or roster rebuild. Provider may be open; Core does not pretend otherwise. |
| Receipt while admin CANCEL or operator-cancel intent owns the path | Retain accepted receipt/evidence without voting admission; preserve request metadata and continue only its fenced cancellation/reconciliation path. |
| Existing admitted-before-close proof, exact same receipt replay after close | Preserve original proof/time/decision and newer state. This remains a normal close candidate, not never-opened cancellation. |
| Existing proof, contradictory receipt | Preserve original evidence, block for integrity review. No overwrite, reopening, result or forced cancellation. |
| Stale/expired completion or rejected delivery fence | Preserve only the observation allowed by the existing attempt rules. No first proof, receipt/domain write or admission. A later accepted reconciliation is a new acceptance point, never backdated. |
| Advanced legacy state/receipt without versioned proof | Preserve state/receipt, classify unknown confirmation for review. Do not invent a pre-close or never-opened classification from today’s replay. |

Existing status/receipt/journal rows stay unchanged on upgrade: no fabricated
backfill from `completed_at`, dispatch time, update time or a provider block.
In particular, a preexisting receipt or delivered legacy command with no versioned
proof (even while Core is PUBLISHED) is unknown, not a new first confirmation
classified by today's replay. Absence of a proof alone does not prove absence of
earlier admission. The rollout needs explicit protocol/cohort provenance before
creating first-confirmation evidence for old pending commands, not a guessed
timestamp or an automatic upgrade of every legacy row.
Future closing must require admitted-before-close proof, not just OPEN or a raw
receipt. Unknown legacy confirmation is a separate rollout/repair decision, not
blanket permission to SEAL or cancel. #233 publication completion is not OPEN proof.

## 3. Restart-safe operational discovery

Discovery is read-only advisory input, not cancellation authority. Use bounded
UUID keyset sweeps, advance after failed/busy items, wrap for later retries and
recheck facts with fresh DB time under the motion lock before recording a condition.
No single bad UUID may monopolize discovery; capacity/index costs need measurement.

| Candidate class | Handling |
| --- | --- |
| Expired PUBLISHED, no snapshot/OPEN command/dispatch evidence | Propose expired-before-preparation condition. Local cancellation only after authoritative absence/controlled-writer recheck, not a stale anti-join alone. |
| Prepared OPEN without accepted pre-close admission | Distinguish never-dispatched, unresolved/legacy attempts and known late receipt. Never merge them into one “safe to cancel” flag. |
| Delivered OPEN + late confirmation proof | Discover from proof/condition even though the job is not blocked. No ordinary OPEN requeue just to make it visible. |
| OPEN/advanced row lacking versioned confirmation proof | Unknown legacy evidence; inspect/repair via a separately approved disposition, without reclassifying legitimate older voting. |
| Existing condition with operator intent / later evidence | Re-read the persisted intent/evidence/resolution; restart must not enqueue a second logical cancellation or clear the condition merely because a worker restarted. |

Propose append-only condition/evidence events with a current revision/projection;
an immutable resolution event supersedes handling without deleting the history.
Exact kinds/reason codes, index and projection schema need review. A condition is
not proof of provider quiescence. Existing recovery metadata output can be extended
deliberately to list/inspect these classes, without roster/account payloads,
capability/lease tokens or raw provider errors. CLI cursor/revision is navigation
and a stale-write fence, never authorisation.

**Prepared but proven never dispatched: VMS accepts local abort.** VMS creates its
motion only inside OPEN after roster checks; a CANCEL for a motion it never saw
returns operator-class 404 and writes nothing. Core must prove under the motion
lock that **no attempt reached dispatch**, then atomically prevent every later
dispatch of the existing command. Preserve the frozen artifacts/history; do not
fabricate provider delivery or create a new OPEN just to make CANCEL possible.

This is stronger than finding no current dispatched attempt or a NULL timestamp:
prove complete attempt/writer provenance, including legacy/uninstrumented paths,
and fence already-claimed senders at the final dispatch-authorisation seam. A
missing proof, including legacy uncertainty, is treated as dispatched/unresolved
for recovery routing, not granted the local shortcut. Core's persistence/lock/
dispatch-inhibition implementation and rollout proof still require review/tests.

## 4. New audited cancellation action, not requeue with a new name

Use the #167 execution/audit pattern, not its existing job-only transition:

1. New proposed CLI action targets the **motion**, with request UUID, closed-set
   reason (for example voting-never-opened), trusted UID/GID and an expected fence.
   No arbitrary admin UUID, timestamp, status, force or ignore-older-attempts flag.
2. The expected fence binds motion status/deadline, condition revision, OPEN command
   identity (or authoritative absence), command status/attempt generation/receipt,
   relevant attempt observations and cancellation/SEAL intent. Attempt count alone
   misses later observations without a new claim. Never print/accept a lease token
   as a substitute for trusted execution authority.
3. Reuse a request-ID-before-domain lock order, then **motion -> command(s) ->
   attempts**, with stable order where plural. Existing preparation's organisation
   -> motion -> users path must not be inverted. Current job-only recovery must
   not acquire a motion after its job lock or be nested inside this path.
4. Under those locks, re-read actual state, post-wait time and the full expected
   fence. Refuse a changed deadline/status/proof/intent/attempt observation, any
   conflicting SEAL/result, unknown confirmation, missing prerequisites or lease
   ownership not safely resolved. An expired lease alone is not such resolution.
5. Bind the request ID to action, motion, expected fence, reason and trusted actor.
   Identical replay returns the existing outcome unchanged; conflicting reuse
   refuses. Commit request/audit, durable intent and local transition or remote
   command together. Audit/intent failure rolls everything back.

Existing `delivery_recovery_requests` requires a job target and has job-status
fields; it cannot represent a genuinely never-prepared motion. Prefer a reviewed
motion-lifecycle audit/intent family (or explicitly version the existing schema),
never a ghost OPEN command/attempt invented just to satisfy that FK. Request-ID
uniqueness is required across actions within that family. Do not claim global
dedupe across old job recovery and a new table without a shared registry or
cross-family conflict design; that is another schema decision.

- **Never prepared:** with the under-lock authoritative absence fence, complete
  local cancellation, NULL journal actor proposed, no provider command/roster.
- **Prepared, proven never dispatched:** locally abort using the provider-accepted
  predicate above and a durable final-dispatch prohibition. Retain the existing
  OPEN command/snapshot and audit the abort; no fake successful OPEN/CANCEL
  acknowledgement or synthetic remote CANCEL command. Exact stop representation
  and stale-claim fencing remain Core schema/implementation work.
- **Known late-opened provider:** commit one stable CANCEL intent/command for
  ordinary fenced delivery, preserving OPEN proof. This is intent, not completed
  cancellation. Do not mark CANCEL delivered before its actual provider response.
- **Unresolved prepared OPEN:** cancel intent can suppress new voting admission,
  but CANCEL dispatch stays blocked by the accepted older-OPEN ambiguity rule.
  No timeout, BLOCKED state, inspection or later insufficient funds overrides it.

Cancelling remotely requires resolution of the **logical OPEN history**, not
assumed physical sender quiescence. VMS explicitly accepts exact OPEN reconciliation
after close: it may anchor/open remotely, but the signer cutoff/post-lock token
check leaves no new voting time. Core must retain the same command/roster and use
a separately audited/fenced reconciliation purpose; no ordinary fresh post-close
opening, extended deadline or voting promotion. The accepted class predicates are:

| Validated exact OPEN outcome | Recovery handling accepted by VMS |
| --- | --- |
| `success` | VMS holds the motion; CANCEL can follow, subject to Core intent/current lifecycle/SEAL fences. Preserve receipt and first-confirmation classification; success is not proof that every network sender has stopped. |
| `cancelled` | Reconcile existing cancellation; do not send another CANCEL or reopen. |
| `conflict` / `operator` | Operator inspection, no blind CANCEL; a 401 rejects before reading the motion and settles no older attempt. |
| `retry` | Still unresolved; no inference of safe CANCEL from a timer/lease/BLOCKED state. |
| `retry-or-cancel` | CANCEL only when no older attempt remains unresolved. Later insufficient funds settles only that request. |

VMS confirms that a valid CANCEL 204 is terminal for the remote lifecycle even
against older senders: a cancelled motion never transitions back to open and a
later OPEN receives 409. An already-in-flight anchor can nevertheless still land;
an exact later OPEN retry can record that proof row without reopening. Preserve
this distinction: successful cancellation is not proof of no later chain write,
and that observation is not permission for an unfenced ordinary OPEN replay.

The provider aligned `vms/API.md`'s overbroad “status other than 503” wording
with these fixture classes in merged #240 (22 October). This Core integration does
not change that API. Core's accepted-result evidence/intent linkage, dispatch-purpose
fencing, #205 recovery and deployment timing remain implementation prerequisites.

Current command-only claiming can remain advisory, but must not itself authorise
HTTP. A future OPEN-specific dispatch guard needs motion-before-command locking,
the current stop/deadline/purpose predicate and atomic attempt permission. It must
not call a separately committing command-only beginDispatch while holding an
outer motion transaction. All HTTP/signing remains outside locks. Superseded or
in-flight senders still require the existing uncertainty treatment.

On valid CANCEL completion, atomically fence receipt/outcome, resolve the intent,
journal to existing `CANCELLED_BY_ADMIN` and keep immutable admin-request fields
unchanged. Proposed journal actor is NULL; trusted operator identity is in audit.
Cancellation 409 for sealing/sealed is not success: retain intent/resolution
evidence, stop blind retry and reconcile. No rewritten metadata or fake result.
Late OPEN success after a committed stop intent can retain accepted proof but
cannot promote voting. Completed cancellation/advanced state is never reopened.

The frontend uses ordinary cancelled/no-result after completion. Before it, the
accepted evaluation “Finalising results” gap remains, with prompt safe operator
handling under #190/#186. No new public label, status enum or DTO flag is selected.

## 5. Planned regression matrix (not implemented evidence)

| ID | Retain before activation |
| --- | --- |
| E1 | First acceptance before/equal/after close, including SQL microsecond boundaries: one correct proof, admission decision, journal and no forbidden SEAL/result. |
| E2 | Receipt arrives before close but waits behind motion/command/attempt locks past close; classify from the selected post-wait DB acceptance sample. |
| E3 | Valid pre-close acceptance followed by commit after close follows normal closing per VMS acceptance; at/after-close acceptance remains late. Test both without claiming commit/usable-voting evidence. |
| E4 | Genuine admitted pre-close receipt replay after close/sealing/terminal state preserves proof, original time and normal closing classification. |
| E5 | Contradictory hash, wrong motion/command/attempt/type, legacy attempt, invalid encoding and expired/taken-over lease cannot grant admission or replace proof. |
| E6 | Stale success observation is retained if allowed, but cannot produce confirmation authority. Later accepted proof uses its own real time. |
| E7 | Inject receipt/proof/condition/journal/intent/audit write failures; all coupled changes roll back, including command fence/completion. |
| E8 | Crash after committed receipt/proof but before response; discovery resumes from durable evidence with no duplicate command, proof or backdated time. |
| E9 | Expired never-prepared motion is found despite no job; actual concurrent preparation/local cancellation in both lock orders cannot leave partial artifacts or fictitious provider completion. |
| E10 | Proven never-dispatched preparation locally aborts while retaining artifacts and blocking every later dispatch, including already-claimed senders. Missing/legacy proof routes as dispatched/unresolved; unknown historical admission is neither automatically sealed nor cancelled. |
| E11 | Discovery spans more than one page, busy/invalid rows, equal due times, restart and wrap; no starvation, raw payload disclosure or mutation by inspection. |
| E12 | Identical concurrent request UUID applies once; conflicting actor/reason/fence/motion/action reuse refuses. Test the chosen cross-family request-ID policy. |
| E13 | Fresh observation without incremented attempt count invalidates stale inspection fences; a new lease, proof, SEAL/result or changed condition also refuses stale action. |
| E14 | Admin CANCEL, close, accepted OPEN and operator intent race in both orders; no voting after stop intent and no ordinary admin cancellation at/after close or once SEAL intent exists. |
| E15 | Exercise all five exact OPEN response-class rows above after close. Older ambiguity followed by insufficient funds, BLOCKED, lease expiry, 401 or generic state read never permits unsafe CANCEL; no new command/roster or voting admission. |
| E16 | An old sender continues across intent/lease takeover/CANCEL 204; no local/remote reopening or overwrite of newer cancellation evidence. An anchor may still land and its later proof recording does not imply resumed voting or safe unfenced dispatch. |
| E17 | Remote CANCEL 204/replay, 409 sealing/sealed, transport loss, malformed/unknown response and fencing takeover preserve honest intent/completion and immutable admin metadata. |
| E18 | Recovery/discovery publication/journal candidate guards and D11 remain enabled; no fake admin, erased identity reuse, trigger-disabling cleanup or new electorate rule. |

## 6. Remaining Core decisions before a SQL prototype / implementation

Do not re-request VMS acceptance of the clock/E3, conditional local abort or the
exact-response recovery table: that provider answer is recorded above. Remaining:

1. Core/product: confirm the proposed adoption of the VMS-accepted logical sample/
   E3 interpretation as Core policy; preserve exact deadline/admission binding and
   no physical commit-time promise. Any stronger requirement must be explicit.
2. Core/schema owner: select proof/condition/intent/audit representation, same-motion/
   attempt FKs, immutability, revisions, request-ID namespace and discovery budgets.
   VMS explicitly leaves this representation to Core; it is not schema approval.
3. Core: specify demonstrable complete no-dispatch provenance, legacy rollout and
   the durable abort/final-dispatch guard, including already-claimed/old writers.
   Unknown historical confirmation remains a separate repair/disposition question;
   no local abort based on missing timestamps alone.
4. Core: bind accepted exact OPEN outcomes to the audited cancellation intent and
   frozen command, with current lifecycle/SEAL checks and recovery-purpose fences.
   Implement/test the provider-accepted predicates rather than substituting
   “non-503”, generic reads or lease expiry; retain #205/deployment prerequisites.

Then implement isolated upgrade/rollback/race tests against genuine publication,
followed by Core/BFF/provider/deployment acceptance. The current green preparation/
delivery suites do **not** prove any of E1–E18 for this proposed extension. No new
environment flag, worker, signer, CLI capability or public authority is enabled.

## Verification of the reconciled preparation candidate — 21 October

After reconciling with main `1561650`, existing scheduler-focused tests pass
16/16, the complete API/unit suite 221/221 and DB suite 164/164, no skips. Both
TypeScript checks, build, all 12 deployed migrations, Prisma validation and
deployed-schema no-drift pass. Source/baseline/clock-gap checks, E1–E18 completeness,
relative document references and diff/whitespace checks pass for these documents.

Those suites exercise the existing disabled preparation/delivery behavior. No
first-confirmation/condition/intent schema is installed and E1–E18 are **not**
implemented. This is not #233 candidate-schema compatibility, a browser/BFF/WAF
or live VMS/chain test, a deployment capacity result or policy/runtime acceptance.

Provider-answer reconciliation is docs-only. E1–E18 remain planned, not newly
implemented or passed. This update checks document scope, references, matrix and
whitespace only; no build, DB/browser/provider rerun or cache recreation is needed.
