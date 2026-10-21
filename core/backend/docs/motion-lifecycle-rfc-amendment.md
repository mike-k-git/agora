# D1/D17 alignment text and shared patch — for #184/#192 review

**Decided 19/10, not built yet — shared RFC patch prepared after #220 merged.** Read with
`late-open-closing-policy.md`. Reflects Eduardo/Mikhail's October 19 decisions.
#220 deliberately left D1/D17 to Core's draft. #223 now carries the matching
`RFC.md` D1/D17/R1/glossary patch against main `1561650`; owner review and merge
remain outstanding. Runtime acceptance is separate.

## D1 prose / state descriptions to replace

The scheduled voting window is at least 30 minutes from `opensAt` to `closesAt`;
administrators may set a longer window. It is never extended for opening delays.
Publication precedes the scheduled opening, with no fixed minimum reading delay.

Core exposes voting only after verified VMS OPEN confirmation and while its
close-bounded admission checks still permit an action. VMS stores no motion
deadline: Core refuses cast/withdraw independently of scheduler progress and
uses close-bounded tokens with VMS post-lock expiry checks. The existing signer
may conservatively stop admission in the fractional-second tail before close.

An OPEN first confirmed before close uses the remaining window. If less than
30 minutes remain, the admin is warned and may cancel before close/before SEAL
intent and create another motion. This is not an automatic reschedule/cancel.

An OPEN first confirmed at or after close is an operational error, not a completed
vote. Core records the verified receipt and sends no SEAL or result. A motion
expired before roster preparation follows
the same operational-error direction without inventing a late roster. An audited
InfraOperator procedure cancels these motions; it is not ordinary admin authority
and is not automatic cancellation. Exact replay of an earlier genuine pre-close
confirmation does not reclassify a motion as never opened.

First confirmation exactly at `closesAt` is also too late, as agreed on #192.
The InfraOperator uses a new audited recovery-CLI command with a request ID,
reason code and expected-state fence. Late-opened motions use normal CANCEL
delivery; never-prepared motions cancel locally. Completion uses the existing
`CANCELLED_BY_ADMIN` enum (a legacy name), without fabricating an admin identity
or rewriting the immutable admin request fields. Core proposes a NULL journal
actor; the separate audit supplies trusted execution identity and attribution.
These mechanisms are specified direction, not implemented CLI capabilities.
Between close and completion of operator cancellation, the frontend cannot
distinguish a never-opened motion from one genuinely finalising. It may show
"Finalising results" in both cases. Eduardo accepted this gap for evaluation on
October 20; cancel promptly under #190/#186, without bypassing safety fences.
That display does not imply a SEAL or result and never authorises them for a
never-opened motion. After cancellation the UI uses the ordinary cancelled
display with no result. No special technical-failure label or new DTO field is
required. This is decided presentation policy, not implemented recovery behavior.

For a normally opened motion, at close Core ends voting independently of the
scheduler and presents finalising results until validated result evidence is
available. The close transaction journals `OPEN -> SEAL_IN_PROGRESS` and enqueues
one SEAL. A valid SEAL receipt and matching validated tally precede terminal
`CLOSED_YES`, `CLOSED_NO` or `CANCELLED_NO_QUORUM`. Deadline closure alone does
not establish a result; the never-opened path never receives those outcomes.

- **OPEN:** VMS opening confirmed; actual action availability also requires the
  unexpired deadline, current Core account/frozen-unit authority and no stop intent.
- **SEAL_IN_PROGRESS:** Voting unavailable; closing/anchor/result reconciliation
  is pending. It may include fetching/validating a result after SEAL receipt.
- **SEAL_FAILED:** Closing or finalisation requires InfraOperator intervention;
  it is not evidence that anchoring failed or that voting is available.
- **Admin cancellation:** Only PUBLISHED/OPEN before close and before any SEAL
  intent, with the existing authority checks and immutable request evidence.

Cancellation after OPEN does not erase an already-anchored roster commitment.
Retain proof/attempt/history evidence and the accepted older-OPEN ambiguity guard.
No failed/expired job or generic state observation proves all old senders stopped.

## D17 replacement

At and after the effective deadline, Core refuses ballots regardless of scheduler
or delivery state. Closing failures never make the motion votable again.

SEAL transport uncertainty and documented 503 responses, including insufficient
funds, remain pending with bounded backoff. They do not permit automatic CANCEL,
reopening or assuming remote work stopped after a fixed number of retries.
`409 motion is not open` stops blind SEAL retry and requires lifecycle/history
reconciliation. Authentication/configuration failure, unknown motion, lost or
conflicting roster/anchor, server error and malformed success require operator
review under the accepted provider classifications.

A SEAL 200 supplies the decision anchor transaction, not the outcome. Core
persists it under the delivery fence, validates matching tally evidence, and
persists the immutable result and terminal journal transition atomically. A
crash or transport failure after the receipt resumes result reconciliation;
it does not discard the receipt or require another logical SEAL command.

`SEAL_FAILED` indicates operator-blocked closing/finalisation, including blocked
validation after an anchor receipt. The InfraOperator repairs the cause and
uses audited, fenced recovery to resume the same SEAL/result evidence. An
organisation admin cannot re-seal, reset proof/history, or restore OPEN. Alerts
and later notifications report failure but do not change authority or state.

## R1 replacement and glossary alignment

**R1 — Closing/delivery failure:** a failed scheduler, provider or chain call can
delay sealing/results but never extend voting. Retryable uncertainty retains
the same operation/evidence; operator-classified failures stop automatic
progress for review. Recovery is an audited InfraOperator operation, not an
admin dashboard re-seal. A late first OPEN confirmation is a separate
never-opened technical error with no SEAL/result and explicit operator cancellation.

**SEAL_FAILED:** Core state for operator-blocked closing or result finalisation;
not proof of a failed anchor. Voting remains unavailable; the same accepted
operation/evidence is resumed after repair.

## Agreed decisions and remaining implementation review

1. Equality and terminal mapping are agreed above. The persisted confirmation
   evidence/clock predicate remains implementation review; do not substitute
   replay/dispatch time or backdate evidence.
2. Specify operational-condition evidence, CLI expected-state fence, audit/intent
   schema and reason codes, preserving all older remote-attempt safeguards.
3. Review Core's proposed NULL journal attribution and separate execution audit;
   no new Core-user identity or mutable admin-request exception is introduced.
4. Publication stores per-eligible-membership notice rows atomically now; list,
   read state and push are later #194/#201 consumers. Shared organisation events
   contain only data every member may see; personal notices stay recipient-only.
   The D1 publication wording should say eligible memberships, not eligible units.

Do not copy this draft into the RFC as a claim that those recovery mechanisms or
new state transitions already exist. No changes to D11/lost-factor erasure,
receipt dual-role privacy or shared code are implied by this closing amendment.

#220 merged as `ef2cdf8`; #221 followed, so this branch is reconciled with main
`1561650` before its shared-RFC patch. D1/D17/R1 and the SEAL_FAILED glossary entry
retain "decided 19/10, not built yet". Nothing here grants merge or runtime approval.
#224 is deferred beyond evaluation: this amendment does not change D11 membership
ending, future roster eligibility or existing frozen electorates/proofs.
