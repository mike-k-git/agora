# Inactive resident ballot route candidate — #191

1 November 2026. Core-only preparation from main `f743860`, independent of #295.
`ballot-routes.ts` is not imported by `app.ts` or `index.ts`; there is no runtime
registration, signer/configuration loader, listener or voting activation.

## Alignment and scope

- #191 and the reviewed/landed #253 boundary: one explicitly selected frozen
  unit, YES/NO and separate withdrawal, authenticated Core actor, confirmed OPEN,
  active account, native post-wait DB deadline and conservative signer cutoff.
  Administrator standing alone grants no ballot rights; a resident who is also
  an admin retains their own frozen rights. Pending invites or later membership
  do not substitute for frozen authority. No live-membership policy is added.
- Reuse `createBallotAuthorizationRepository`, `createBallotActionService`,
  `createVmsUserTokenSigner` and `createVmsBallotClient`. No provider/auth/token,
  lock-order, retry, expiry, schema or VMS fixture changes. No Core ballot store.
- #267: Core owns its level-A checks; Eduardo owns the external harness. These
  tests do not report a level-B/browser/Fuji journey PASS or add a fault runner.
  No rehearsal-stack changes, normal-stack reset or new running feature.
- Draft/read/publish adapters already exist as `catalog-routes.ts` and
  `publication-routes.ts`. Reuse them; do not duplicate them here.
- #276/B07 and #191's frontend questions are unanswered. Result reads, receipt
  download envelopes, `myVote`, ABSTAIN and manual sealing are outside this slice.

## Proposed HTTP boundary — frontend agreement still required

These paths, Core DTOs and error/status mappings are **candidates**, not an
accepted BFF contract. Preparation does not settle unanswered owner decisions.

| Operation | Candidate request | Candidate response |
| --- | --- | --- |
| Cast/change | `POST /motions/:motionId/ballots`, strict `{unitId, choice: "yes" | "no"}` | 200/201, exact five-field VMS action receipt: `motion_id`, `unit_id`, `choice`, `salt`, `leaf_hash` |
| Withdraw | `DELETE /motions/:motionId/ballots/:unitId`, no body | Empty 204 |

The action receipt is private operation confirmation, not #193's five-key
verification/download envelope or a current-choice read. The actor always comes
from Core bearer authentication; body/query actor, panel, token and deadline
fields are rejected. Success receipts are projected explicitly and rebound to
requested motion, unit and choice. No admin/history/current-choice endpoint.

Every registered-candidate response, including parsing/authentication failures,
is `Cache-Control: private, no-store` with `Vary: Authorization`. The normal
runtime continues to answer 404 because these routes are absent. The candidate
never logs request bodies, choices, receipts or capabilities; existing safe
request logging records route patterns, not raw identifiers/headers/bodies.

Candidate errors contain only `{outcome,errorCode}` from a finite vocabulary:

| Meaning | HTTP | Outcome/code |
| --- | --- | --- |
| No frozen access | 403 | `refused/access_refused` |
| Unusable OPEN or effective close reached | 409 | `refused/motion_unavailable` or `refused/deadline_reached` |
| Provider says not open | 409 | `rejected/motion_not_open` |
| Exact known lock refusal; explicit voter resubmission only | 503 | `retry/lock_unavailable` |
| Operator/configuration mismatch | 503 | `operator/ballot_unavailable` |
| Ambiguous send, 5xx, lost/malformed success or unexpected exception | 502 | `unknown/ballot_outcome_unknown` |

No `Retry-After`, automatic route replay or background send. A generic HTTP retry
policy must not replay these mutation routes: a delayed replay can overwrite a
newer co-owner ballot (see the [ballot ordering rationale](ballot-client-preparation.md)).
The existing action service alone
may retry one exact `401 invalid_token`, with full fresh DB checks and signing,
without extending the original close. Unknown does not mean rejected/not counted.
No provider text, internal HTTP code, raw exception or credential is echoed.

## Acceptance and remaining gates

Level A uses the actual route/authentication middleware plus the real Core DB,
confirmed-OPEN authorizer, signer and ballot client; VMS replies are synthetic.
Existing authorizer cases retain canonical publication/OPEN, all lock-wait and
freeze/erasure rules. New HTTP cases exercise explicit co-owner/multi-unit rights,
admin-only/held/foreign/erased refusal, deadlines and bounded admission, post-sign
expiry, unknown sends/late acknowledgements, private exact responses, validation,
safe logs and normal-runtime absence. Existing provider fixtures remain required
consumer evidence; none is modified to make a new mapping pass.

Before registration: frontend agreement on the candidate request/error/confirmation
mapping and unknown-state UX; owner review; final-window/provider acceptance (#161 is closed; deployed-profile evidence remains separate) and
measured contention/HTTP margins from #253 (the lock floor is a minimum, not a
worst-case bound); real app-owned configuration/deadlines/erasure reconciliation;
then separate local-services/browser/Fuji acceptance under #132. No capability
switch follows from merging inactive adapters. #295 remains independently gated.

## Validation of this candidate

Fresh Node 24.18.0 / disposable PostgreSQL 18.6, separate non-superuser CREATEDB
review role: 560 API tests; 45 ballot-authorization/resident-HTTP/reference-flow DB
tests; typecheck and build pass, zero failures/skips/cancellations. This includes
12 candidate route boundary tests and 14 new resident HTTP/DB tests. The existing
22 cast/withdraw provider fixtures remain consumed by the full API suite. The
final private-log assertions also pass in a focused route rerun.

The reference-flow tests reuse the already-existing draft/read/publish adapters;
no draft adapter was added here. SQL-based short-window fixtures are labeled
legacy/negative test data, not a real >=30-minute service journey. Full DB,
publication-compatibility, migration/no-drift, external harness/browser, actual
provider contention, process grace and Fuji acceptance were not run for this
route-only candidate. No schema or migration changed. #295 is untouched.
