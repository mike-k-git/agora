# ADR proposal: versioned voting rule profiles

**Status: later-extension proposal, awaiting Core/VMS and frontend acceptance.**
Tracking: [#158](https://github.com/mike-k-git/agora/issues/158), linked to #132
and the Core motion API slice #157. Core supports this direction. This note
does not amend RFC D3-D5, accepted wire schemas or Merkle preimages, and does not
authorize VMS/frontend changes, migration or runtime activation.

## Sequencing decision: legacy journey first

Complete #157 and the subsequent legacy publication/opening, runtime, ballot and
results slices using the existing accepted semantics. This ADR does not block
that work. The first public Core API has no `ruleProfileId`, new choices, attendance
or configurable-action fields; no profile migration/registry is required now.
Normal legacy API review and provider activation prerequisites still apply.

The descriptive name `legacy-unit-v1` below is proposed terminology, not a field
that the current code stores or a new accepted wire value. Earlier issue discussion
requiring that field in the first draft API and gating all publication on #158 is
superseded. New-profile publication is gated; legacy publication is not.

## Decision proposed

Use named, immutable rule-profile versions rather than arbitrary combinations
of switches. When implementing this extension, preserve the exact current
semantics under an explicit legacy mapping and add one precisely defined
abstention-enabled profile first. Every extra combination
needs another reviewed version and an acceptance matrix. Do not build a general
legal-procedure engine for the first Transcendence release.

`ABSTAIN` is an affirmative ballot action, distinct from withdrawal and from
having cast no ballot. Never silently translate it to `WITHDRAWN`, because that
can change quorum, the passing denominator and the meaning of the UI action.

## Legacy behavior and later profile candidates

These names and definitions are review candidates, not accepted API values.

| Rule | `legacy-unit-v1` | Proposed `unit-abstention-v1` |
| --- | --- | --- |
| Voting identity | Frozen unit; co-owners share one latest ballot | Same |
| Active choices | YES / NO | YES / NO / ABSTAIN |
| Ballot participation | Latest YES/NO units | Latest YES/NO/ABSTAIN units |
| Withdrawn/no-ballot units | Not participating | Not participating |
| Quorum basis | Headcount; frozen eligible-unit denominator | Same initially |
| Passing denominator | YES + NO | YES + NO (abstention excluded) |
| Comparison | YES >= explicit threshold * denominator | Same proposed comparison |
| Zero passing denominator | Failed if quorum met; no-quorum otherwise | Same proposed rule |
| Change/withdraw/re-cast | Available while VMS lifecycle is OPEN | Individually specified permissions and committed cutoffs |
| Independent UTC deadline in VMS | Not currently present | Enforced by VMS |

The new profile's counting choices must be confirmed by the owners. At a 50%
threshold, `>=` lets a tie pass. The UI must say "at least", not "strict majority".
Quantized decimal percentages are not exact rational fractions such as two-thirds.
Other denominator/comparison choices require another explicitly reviewed profile.

Example boundary cases for the proposed new profile:

- Two eligible units, YES + ABSTAIN, quorum 100%, passing threshold 66%: quorum
  is met and the motion passes because YES/(YES+NO) is 1, not 1/2.
- YES + NO + ABSTAIN, quorum 100%, threshold 50%: quorum is met and the tie passes
  under `>=`; a strict-majority profile would need a different comparison.
- All ABSTAIN with quorum met: passing denominator is zero, so the motion fails.
- All WITHDRAWN or no ballot, positive quorum: no quorum. Zero quorum must also
  have an explicit tested outcome; the legacy zero-denominator rule is failed.

## Effective profile and mutation enforcement

The complete effective definition must specify at least:

- Stable profile ID/version, allowed choices and unit/weight semantics.
- Participation/quorum metric, frozen denominator, threshold and boundary rule.
- Passing metric/denominator, threshold, comparison and zero-denominator behavior.
- Initial-cast, change, withdrawal and re-cast permissions.
- Applicable absolute UTC cutoffs (or explicit lifecycle-based legacy gates).
- Exact replay behavior, action classification and deadline linearization.
- Whether attendance is relevant and its independent authoritative source.

For new timestamp-based profiles, propose `now < cutoff`, with every cutoff at
or before the committed voting close instant. A missing/disabled permission must
not become a client-derived default. Sample authoritative server/database time at
the mutation's serialization point after lock acquisition, not at HTTP arrival.
Mikhail must confirm the clock, lock order and exact replay semantics: retries
must not manufacture permission for a new action after a deadline. Test changed
ballots, withdrawn latest events and exact duplicate requests separately.

VMS enforces the frozen rules on every mutation. Core independently verifies
the active actor and frozen unit authorization. A disabled UI control or a JWT
lifetime is not a voting-deadline enforcement mechanism. Neither service silently
defaults an unknown profile to legacy semantics.

## Attendance is not a ballot

Meeting attendance must have an independent source and correction/audit model.
Do not infer attendance from YES/NO/ABSTAIN or show a withdrawn ballot as absence.
The first profiles can explicitly select ballot-participation quorum only.
Attendance-based profiles remain unavailable until the owners define collection,
who may attest/correct attendance, co-owner/unit counting, its freeze boundary and
personal-data retention. Attendance collection is a separate implementation slice;
it is part of the design decision, not an implied field with invented values.

## Persistence, publication and commitments

Proposed ownership: Core owns draft selection and the immutable opening snapshot;
VMS persists the complete effective copy and owns voting enforcement/evaluation.
The shared request and validation contract must define how those copies agree.

Publish the selected profile and decision parameters with the motion. After
publication they cannot be edited. At opening, freeze all effective parameters,
including applicable action cutoffs, together with the roster before voting.
Store enough canonical data to reproduce the outcome even if application defaults
or the profile registry later change. ID/version alone is insufficient without
an immutable definition; store the effective definition or equivalent immutable
reference and digest as agreed in the contract.

The current policy leaf commits only passing threshold, quorum basis and quorum
threshold. It does not explicitly commit abstention or new deadline/action fields.
Existing legacy roots retain that exact preimage and its fixed legacy meaning.
New profile commitments must bind the complete effective definition using reviewed
canonical bytes, domain separation and proof/preimage versioning. Concrete bytes,
hash/reference strategy and version numbers belong to the joint contract, not an
unilateral Core implementation. Update signatures, proofs, fixture vectors and
independent verifiers as needed; never rewrite an old anchored root or receipt.

## Compatibility and rollout

1. Approve the ADR/contract, numerical/action matrix, schema and test vectors.
2. The future migration explicitly maps existing records to the documented legacy
   behavior. Do not infer new rules from creation timestamps/application defaults,
   recalculate old outcomes or convert ballot choices. Old client requests that
   omit a future optional selector keep exact legacy semantics; explicit unknown
   or unsupported profiles are rejected, not silently downgraded.
3. Before new DTOs claim selected profile metadata, persist and validate that
   selection in Core. This is a later-extension requirement, not a prerequisite
   for the first legacy draft/read API. Until then the existing internal repository
   and strict legacy inputs stay unchanged and reject unsupported profile fields.
4. Decide explicitly how already-published/unopened motions are handled: never
   silently assign them new rules at opening.
5. Deploy provider/verification capability before enabling new-profile senders.
   Then land Core consumer and frontend adaptation with provider/consumer tests.
6. Default new-profile creation/activation off until every reachable provider,
   verifier and client is capable and the coordinated acceptance flow passes.
7. Once a new profile has been opened or anchored, incompatible rollback must
   disable new writes and retain capable readers/reconcilers for that history.
   Unknown profiles fail closed; legacy fixtures and proofs remain verifiable.

The existing legacy OPEN/erasure interface and legacy motion APIs remain usable
through this sequence; legacy requests do not wait for profile capability.
Whether a new versioned request explicitly carries a legacy profile or the adapter
uses the existing legacy request must be specified and tested before release.

## Acceptance and responsibilities

- Core/VMS owners approve schema, status/idempotency/timeout implications, stored
  data ownership, canonical profile commitment and rollout. Oleksandr accepts the
  user-facing representations and behavior.
- VMS tests YES, NO, ABSTAIN, WITHDRAWN and no ballot, all numerical boundaries,
  co-owners, every permitted/refused action, cutoffs after lock waits and concurrent
  cast/withdraw/seal. Consumer fixtures prove Core classifies those outcomes.
- Frontend/mock use the selected profile for controls, participation and results;
  no turnout/tally is disclosed before seal (RFC I7).
- Core tests immutable selection/opening snapshots and mismatched/unknown-profile
  rejection. Legacy proof/receipt fixtures and new versioned verifier cases pass.
- A named configurable profile does not establish legal validity. Any profile
  described as legally binding must be tied to the applicable procedure/governing
  rules; no generic profile or UI default should make that claim.

Implementation tasks follow the accepted contract: shared contract/fixtures,
VMS persistence/evaluation, Core selection/snapshot/consumer, frontend/mock and
activation. Existing #157 and subsequent legacy integration work continue
independently. Public profile metadata and **new-profile** publication/opening wait
for the relevant decisions; no new legal/voting capability is claimed by the
legacy flow.
