# Legacy Core motion publication proposal — #168 / #132

**Status: proposal for interface/lifecycle review, not an accepted contract or
implementation.** Core accepts the direction below. Oleksandr's consumer
agreement and the RFC-owner decisions remain outstanding. This document alone
authorizes no migration, handler registration or worker activation.

## Purpose, ownership and references

Publish an existing ordinary draft into its immutable reading stage, with
append-only publication evidence and atomic in-app notices. Core implementation
scope is `core/backend/**`. Frontend/BFF, VMS, infrastructure and shared contract
changes retain their respective owners and require explicit agreement.

- [#168](https://github.com/mike-k-git/agora/issues/168): this focused slice.
- [#132](https://github.com/mike-k-git/agora/issues/132): legacy voting integration.
- [#157](https://github.com/mike-k-git/agora/issues/157) and
  [#159](https://github.com/mike-k-git/agora/pull/159): draft/read API candidate;
  its metadata/query/error contract still awaits frontend agreement.
- RFC I1/I3/I4, D1/D2/D14: audit, publication immutability, opening-time freeze,
  preparation/reading stages, eligibility and in-app notification delivery.
- `src/modules/motions/repository.ts`, `delivery-repository.ts` and
  `src/modules/memberships/coordination.ts`: existing freeze/delivery lock order.
- `core/backend/docs/vms-delivery-design.md`: durable handoff and ambiguity rules.
- `core/backend/docs/motion-publication-analysis.md`: preparation analysis of lock
  paths, legacy/fixture hazards and the future acceptance mapping; not approval
  of the proposed implementation.
- [#155](https://github.com/mike-k-git/agora/issues/155): later OPEN activation
  prerequisite. #158 profiles and #161 signer registration are separate work.

Publication selects no roster, issues no voting capability and contacts no VMS.
The later opening boundary still freezes actual eligibility and enqueues OPEN;
verified, fenced provider success may then promote Core to OPEN.

## Core-approved direction

1. Publish an existing ordinary DRAFT; create-and-publish is a later operation.
2. Include in-app notification persistence in the publication transaction,
   following D1/D14 rather than claiming a notification that has not been stored.
3. At the post-lock database-clock validation boundary require
   `publishedAt < opensAt < closesAt`. There is no fixed minimum reading interval.
4. Record one immutable publication event per motion; its timestamp is the source
   of `publishedAt`. Never infer it from mutable `updatedAt` or draft creation.
5. Notify eligible, active memberships, including co-owners. This is narrower
   than the mock's organization-wide broadcast and needs frontend acceptance.

## Candidate HTTP contract — requires agreement

```http
POST /motions/{motionId}/publish
Authorization: Bearer <Core access token>
Content-Type: application/json

{}
```

The body is strictly empty JSON. Organization, actor, state, content, policy and
schedule come from authenticated authority and persisted motion data. Reject
caller-supplied overrides. Existing Core bearer/active-account behavior applies;
the write transaction rechecks actual organization-admin authority.

Recommended success: `200` with the agreed motion metadata projection and
`Cache-Control: no-store`. Add candidate `publishedAt: UTC timestamp | null`
consistently to create/list/detail/publication metadata: null for drafts and
legacy records with unknown publication evidence. Actor and recipient identity,
recipient counts, roster, ballots and delivery diagnostics stay out of the DTO.
This addition must be accepted alongside #159, not silently added to its API.

Candidate errors use sanitized `{ detail }` bodies:

| Code | Trigger | Proposed detail |
| --- | --- | --- |
| 400 | Malformed path/body or unsupported fields | `The publication request is invalid.` |
| 401 | Missing/invalid credentials or an erased actor | Existing Core authentication detail |
| 404 | Missing motion, foreign organization, or no actual admin authority | `Motion not found.` |
| 409 | Unsupported lifecycle, incomplete/invalid stored draft, unsuitable window, or legacy publication without evidence | `The motion cannot be published in its current state.` |
| 503 | Existing bounded lifecycle/statement contention | Existing retryable Core detail |
| 500 | Unexpected storage/contract failure | Generic sanitized storage detail |

The exact text and classifications require consumer agreement. Validate authority
before returning content/state-specific errors so inaccessible records remain
indistinguishable from missing ones. A storage failure never returns success.

### Replay and lifecycle advancement

- An authorized retry while PUBLISHED, with an existing publication event,
  returns `200` without changing any row or generating more notices. Reauthorize
  the current actor; prior success is not a reusable authorization grant.
- A replay does not revalidate the original publication against today's clock.
  Its original future-window check is historical evidence; an already-published
  motion may legitimately still be PUBLISHED after its nominal opening time.
- Recommended initial handling for OPEN, sealing, closed or cancelled states:
  `409`, never a transition back to PUBLISHED. Following an ambiguous response,
  the caller reads current motion metadata and its stored publication time.
  This reconciles earlier publication without permitting republication.
- Legacy PUBLISHED records without an event are not republished or assigned an
  invented timestamp. Candidate handling is `409`; authorized reads represent
  unknown publication time truthfully. Confirm this compatibility behavior.

This operation is repeat-safe by stable motion identity. Draft creation remains
a separate POST with its own response-loss/idempotency concerns; publication
does not make blind retries of create-and-publish safe.

## Stored validation and timing

Revalidate the locked stored draft, not a request's copy: actual organization,
nonempty title/description, supported vote type, exact legacy ratio bounds and
precision, valid ordered dates, and ordinary-motion content. Reject clause,
proposed-wording and attachment data for this initial ordinary slice. Use #159's
accepted validation/serializer foundation without rounding ratios or silently
trimming/repairing existing stored content during publication.

Sample the database clock after candidate account selection, lock waits and
authority checks. Select final eligible recipients at that sampling boundary,
validate the future window and use that same timestamp for the publication event.
The implementation must prove its candidate account lock set is complete for
that time.

Reject publication when opening is already due or closing is invalid; do not
shift the schedule automatically. The comparison is a database validation
boundary, not a promise that physical commit finishes before a wall-clock instant
or that readers receive a minimum visible reading duration. A required minimum
reading period would need a separately agreed policy.

## Proposed persistence and compatibility

Add a Core-owned append-only `motion_publications` record keyed uniquely by motion
ID, with publishing actor UUID and database timestamp. Preserve the pseudonymous
actor link through normal D11 erasure like existing governance attribution; do
not copy account names or credentials. Read `publishedAt` from this evidence.

Link newly generated publication notices to that event and enforce uniqueness
per **publication + recipient membership** at the database boundary. The exact
table/column names and migration are to be finalized before implementation.

Enforce I3 on stored motion organization, content, vote type, passing/quorum
policy, schedule and clause/attachment references. Prevent a return to an editable
state after publication. Permitted lifecycle transitions, cancellation metadata
and existing delivery operations must remain usable; publication evidence itself
cannot be edited or deleted through ordinary writes.

Migration acceptance must cover existing nullable/legacy motion and notification
rows without fabricating events, timestamps or actors. Protect already-published
content as it stands; do not silently fill historical nulls or overwrite user
data. New publication writes must establish complete evidence and fanout. Existing
tests/seed helpers that insert PUBLISHED motions directly need an explicit
compatibility treatment rather than a bypass in production protections.

### RFC interpretation to confirm

The recommended operation performs preparation synchronously inside one bounded
transaction, with no separately committed preparation job or IN_PROGRESS period.
Confirm how this maps to D1's DRAFT → IN_PROGRESS → PUBLISHED sequence before
choosing the SQL transitions or registering the operation.

Also confirm the relationship to I1: existing Core updates lifecycle fields in
place; this slice adds append-only publication evidence and frozen content, not
a complete journal of every earlier draft edit and every future lifecycle change.
It must not claim that broader audit work is already implemented or silently
amend the shared RFC.

## Notification audience and read-model review

Use the accepted legacy unit eligibility rules at publication time: current
memberships with valid start/end boundaries, active non-erased accounts, eligible
units, OWNER voting or TENANT voting with owner fallback. Include every eligible
co-owner membership. Admin standing alone does not create a recipient membership.

The notices' audience is not the opening roster. Later membership/erasure changes
may affect opening eligibility; they never cause publication replay to regenerate
or retarget notices. An empty eligible audience creates no notices and does not
fabricate voters; later opening still requires a valid nonempty roster.

One account with multiple eligible memberships may have several stored delivery
rows. Oleksandr must agree presentation/deduplication and read-state handling;
do not silently choose a first unit or pretend the mock's broadcast model is
the accepted real model. This fanout records notice delivery only and grants no
ballot authority. Preserve legacy notification rows under the agreed migration.

Atomic persistence means durable in-app notice records, not proof that a browser
has displayed/read them. Publication/notification consumer acceptance must define
how these records reach the live UI. Any notification list/read HTTP adaptation
needs its own explicitly agreed owner scope before public activation.

## Transaction and lock acceptance

Candidate sequence:

1. Resolve organization identity without treating that lookup as final authority.
2. Acquire shared organization membership coordination, then lock the motion.
   Recheck its actual organization; do not acquire an unrelated organization's
   lock after a stale lookup or publish using stale authority.
3. Derive a conservative candidate account set from the stable membership data,
   including the actor. Account for future starts/end boundaries changing during
   waits; a set containing only initially eligible users may be incomplete later.
4. Acquire shared lifecycle locks in UUID order. Recheck actor active state and
   actual admin relation under its shared row lock; determine final recipients
   from the locked state and final temporal sampling boundary.
5. Revalidate stored content/window and applicable publication/replay state.
6. Commit publication state, event and duplicate-safe notification fanout together.

Keep all waits bounded by existing Core transaction/server timeout policy. No
transaction or account lock spans network/chain work. Failure to create any
required event/notice rolls the entire publication back.

Review the complete graph against freeze, membership mutation, queued erasure,
admin revocation and delivery completion. Freeze already takes organization →
motion → sorted user locks. Do not reuse actor-first `withActiveUserLifecycle`
around publication of an existing motion and then wait for its motion row.
Queued exclusive erasure can also block later shared requests; tests must cover
that wait graph, not just uncontended lock order.

## Acceptance matrix

| Scenario | Required evidence |
| --- | --- |
| Resident, foreign admin, missing/invalid authority | Uniform refusal; no content/existence disclosure |
| Actor erased/admin revoked before or during wait | Fresh authority check; no stale publication |
| Concurrent publication | One event and notice set; truthful no-op replay |
| Replay after dates become historical | Preserve original evidence/notices; no new window or recipients |
| OPEN/terminal or legacy unknown publication | Explicit agreed conflict/read-back behavior; no reopening or invented time |
| Missing/invalid stored content/policy/window | No partial publication or silent repair |
| Co-owners, tenant fallback, temporal/erased memberships | Correct reviewed recipient set and duplicate-safe rows |
| Membership starts/end changes while locks wait | Complete sorted account lock set and final-time eligibility |
| Empty audience at publication | No fabricated eligibility; later freeze still validates roster |
| Event/notification/storage failure | Complete transaction rollback; no success/announcement |
| Published-field edit or return-to-draft attempt | Rejected by service and database protections |
| Freeze/queued erasure/admin revocation/completion races | Bounded waits and correct serial outcome without deadlock |
| Legacy records, migration and seed fixtures | Preserved history; no forged metadata or production bypass |
| Public DTO/log output | Actor/recipients excluded; existing retention/redaction rules preserved |

## Review and implementation sequence

1. Record decisions on #168 or the docs-only proposal PR.
2. Oleksandr accepts endpoint/DTO/error/replay behavior and notification
   audience, multi-membership/read-state presentation and consumer path.
3. Mikhail/RFC owners confirm synchronous preparation/I1 interpretation and the
   unchanged opening-time freeze/provider boundary. Any shared amendment requires
   its own authorized review; this Core-owned note is not such an amendment.
4. Finalize the additive Core migration and legacy/fixture rollout plan, then
   implement transaction/service/database protections on a focused Core branch.
   Reuse #159's accepted foundation after merge or through a reviewed stack.
5. Run focused domain/concurrency/schema checks, then `make test-core`,
   `make test-core-db`, TypeScript, migration/drift and diff checks. Verify the
   agreed frontend consumer behavior before registering the public handler.

Due-opening selection/scheduling, OPEN worker activation, voting/withdrawal,
SEAL/CANCEL/results and profile extensions remain separate slices. Publication
creates no roster snapshot, OPEN command, VMS credential or provider request.
