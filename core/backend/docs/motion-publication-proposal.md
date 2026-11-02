# Legacy Core motion publication proposal — #168 / #132

**23 October implementation follow-up:** `motion-publication-candidate.md`
describes the inactive repository/HTTP candidate stacked on #159; the local
`motion-publication-migration.md` follow-up adds production migration preparation.
The #159/#169 frontend boundaries and shared eligibility are accepted; actual
adapter/flow, deployment and exact-head migration acceptance remain outstanding.
The following proposal retains decision history, not the current approval status.

**Status: proposal for interface/lifecycle review, not an accepted contract or
implementation.** Core accepts the direction below. Mikhail confirmed D1's
synchronous preparation, this slice's I1 scope and the opening boundary. Eduardo
and Mikhail agreed the broader I1 exceptions on October 14; their approved journal
implementation #177 is merged (`88c0413`); recovery #167 is merged (`7344d06`).
Publication integration and Oleksandr's HTTP/metadata consumer agreement remain
outstanding. Eduardo confirmed on October 19 that notice persistence lands
atomically with publication now; list/read UI and live push follow in #194/#201.
This
document alone authorizes no publication migration,
handler registration or worker activation.

## Purpose, ownership and references

Publish an existing ordinary draft into its immutable reading stage, with
append-only publication evidence and atomic in-app notices. Core implementation
scope is `core/backend/**`. Frontend/BFF, VMS, infrastructure and shared contract
changes retain their respective owners and require explicit agreement.

- [#168](https://github.com/mike-k-git/agora/issues/168): this focused slice.
- [#170](https://github.com/mike-k-git/agora/issues/170): motion lifecycle journal;
  [Core's response](https://github.com/mike-k-git/agora/issues/170#issuecomment-6112046305)
  selects its publication transition as canonical evidence.
- [#177](https://github.com/mike-k-git/agora/pull/177): merged journal foundation;
  [Eduardo's #169 review](https://github.com/mike-k-git/agora/pull/169#pullrequestreview-5532438202)
  identifies the trigger-time boundary and agrees the membership notice direction.
- [Mikhail's #169 review](https://github.com/mike-k-git/agora/pull/169#pullrequestreview-5482833974):
  synchronous preparation, I1 scope and legacy-compatible opening confirmation.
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
Keep freeze's existing PUBLISHED check unchanged. A legacy PUBLISHED motion
without publication evidence must remain eligible for that existing freeze path;
publication-history availability is not an additional opening prerequisite.

## Core-approved direction

1. Publish an existing ordinary DRAFT; create-and-publish is a later operation.
2. Include in-app notification persistence in the publication transaction,
   following D1/D14 rather than claiming a notification that has not been stored.
3. Against the actual journal trigger's post-lock database timestamp require
   `publishedAt < opensAt < closesAt` before commit. There is no fixed minimum
   reading interval and an earlier clock check is not authoritative.
4. Use the append-only lifecycle journal's DRAFT → PUBLISHED row as the one
   canonical publication record per motion, replacing the separate publication
   event/table proposed originally. Its timestamp is the source of `publishedAt`;
   never infer it from mutable `updatedAt` or draft creation.
5. Notify eligible, active memberships, including co-owners. This is narrower
   than the mock's organization-wide broadcast. Product audience/persistence
   direction is agreed; later frontend presentation/read-state remains separate.

October 19 sequencing clarification on #169: publication stores the notification
rows in the same transaction now. The notification list, read state, reconnect
catch-up and WebSocket UI are later #194/#201 consumers, not prerequisites for
the publication storage slice. Preserve the original publication-time audience
and duplicate-safe references; do not regenerate notices from later memberships.
The public publication HTTP/metadata/replay/error contract still needs Oleksandr.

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

- An authorized retry while PUBLISHED, with an existing publication journal row,
  returns `200` without changing any row or generating more notices. Reauthorize
  the current actor; prior success is not a reusable authorization grant.
- A replay does not revalidate the original publication against today's clock.
  Its original future-window check is historical evidence; an already-published
  motion may legitimately still be PUBLISHED after its nominal opening time.
- Recommended initial handling for OPEN, sealing, closed or cancelled states:
  `409`, never a transition back to PUBLISHED. Following an ambiguous response,
  the caller reads current motion metadata and its stored publication time.
  This reconciles earlier publication without permitting republication.
- Legacy PUBLISHED records without publication evidence are not republished or
  assigned an invented timestamp. Candidate handling is `409`; authorized reads represent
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

The agreed #188 minimum scheduled window is 30 minutes, with longer windows
allowed: validate the complete stored `closesAt - opensAt >= 30 minutes` at
database precision. This is not a reading delay or 30 usable minutes after OPEN
confirmation. Refuse invalid legacy drafts on a new publication; preserve their
readable metadata/history without silently repairing their dates.

After candidate account locks and authority checks, execute the status transition
with the authenticated actor context. #177's trigger samples its own database
clock and inserts the publication journal row. Read that row in the same
transaction and validate `changed_at < opens_at < closes_at` against the stored
values. Select the final eligible recipients at that actual journal timestamp,
then insert the notices referring to this publication. A failed time/audience/
notice validation rolls back status and journal as well as fanout.

An earlier clock reading may only be a preliminary check; it cannot supply
publishedAt or override the later trigger timestamp. Keep timing/eligibility
comparisons in SQL using the persisted timestamp at full precision, rather than
round-tripping through JavaScript Date. The conservative account lock set must
already include everyone who could qualify at that actual timestamp.

Reject publication when opening is already due or closing is invalid; do not
shift the schedule automatically. The comparison is a database validation
boundary, not a promise that physical commit finishes before a wall-clock instant
or that readers receive a minimum visible reading duration. A required minimum
reading period would need a separately agreed policy.

Eduardo suggested a one-minute minimum as a product option. It is not an accepted
requirement here. A fixed gap does not replace validation against the actual
journal time or guarantee reading duration after physical commit. Test an opening
boundary crossed between preliminary validation and the trigger, and prove full
rollback with no notices. No minimum is invented to hide that timing race.

## Proposed persistence and compatibility

Use #170's Core-owned append-only lifecycle journal rather than adding a separate
`motion_publications` table. The DRAFT → PUBLISHED row contains motion identity,
old/new status, authenticated publishing actor UUID and database timestamp.
Preserve the pseudonymous actor link through normal D11 erasure like existing
governance attribution; do not copy account names or credentials. Project
`publishedAt` from that row. Worker-driven journal rows have an empty actor.

Enforce one publication transition per motion. Link newly generated notices to
that specific transition and enforce uniqueness per **publication journal row +
recipient membership**. References must identify the same motion's publication
transition, not an arbitrary OPEN/cancellation or another motion's journal row.
The exact schema, constraints and insertion mechanism require integration review.

The status change, its one journal row and fanout commit atomically. A failed
journal/notice insert rolls the publication back. Replays and updates with no
actual status change append no transition row. Later lifecycle records do not
replace the original publication time or regenerate publication notices.

Enforce I3 on stored motion organization, content, vote type, passing/quorum
policy, schedule and clause/attachment references. Prevent a return to an editable
state after publication. Permitted lifecycle transitions, cancellation metadata
and existing delivery operations must remain usable; publication evidence itself
cannot be edited or deleted through ordinary writes.

Migration acceptance must cover existing nullable/legacy motion and notification
rows without fabricating transitions, timestamps or actors. Protect already-published
content as it stands; do not silently fill historical nulls or overwrite user
data. New publication writes must establish complete evidence and fanout. Existing
tests/seed helpers that insert PUBLISHED motions directly need an explicit
compatibility treatment rather than a bypass in production protections.

#168 must enforce a database new-write rule: a newly inserted motion starts in
DRAFT, and direct PUBLISHED/OPEN/other non-DRAFT INSERTs cannot bypass publication.
This applies to new rows, not a rewritten classification of genuine pre-migration
legacy rows. Seed legacy upgrade cases before the migration; use the accepted
draft/publication path for new-write cases. No production legacy flag or disabled
trigger is a fixture compatibility mechanism. Require acceptance that new
non-DRAFT INSERTs fail while preserved legacy PUBLISHED rows still freeze.

### Confirmed lifecycle and journal agreement

Mikhail confirmed that the transaction itself is D1's IN_PROGRESS preparation
step. This slice can use one DRAFT → PUBLISHED update, with no separately
committed IN_PROGRESS period. Retain the enum for later asynchronous preparation;
no D1 RFC amendment is required for this synchronous interpretation.

He also confirmed that this slice adds publication evidence and frozen content,
not full historical coverage. The preexisting mutable-lifecycle I1 gap is tracked
by #170 and does not block the publication slice on its own. Eduardo agreed the
draft/lifecycle-field exceptions on October 14 and Mikhail confirmed them.
#177 merged the journal and RFC amendment; publication integration, rather than
owner agreement on I1 or journal merge, remains outstanding.

Core selects one canonical journal-backed publication record. The journal landed
first; integrate that actual foundation without creating a second evidence source
or inventing missing history. The older merge-order alternatives are superseded.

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

Eduardo also agrees the membership audience, including co-owners and one stored
notice per eligible unit membership for a multi-unit account. When #168 lands,
include the corresponding reviewed RFC D1 wording update from "eligible units"
to eligible memberships. This is a follow-up for that slice, not an RFC edit by
this docs-only proposal. Frontend presentation/read-state acceptance remains open.

Atomic persistence means durable in-app notice records, not proof that a browser
has displayed/read them. Under the October 19 split, #194/#201 own their later
notification list/read/push consumer acceptance. Do not make that whole consumer
feature a prerequisite for publication storage. Public publication registration
still requires its own agreed HTTP/metadata/authorisation/replay consumer checks.

The organisation WebSocket channel may broadcast only events every member may
see; personal notification content/read state is recipient-filtered. No route
publishes another unit's participation before or after seal; only accepted
post-seal aggregates and the requester's unit receipt are available. Admin role
views have no choice access; the same person's separately held frozen-unit rights
remain resident authority. Trusted Core/BFF enforcement still needs implementation.

#224 defers the erased-owner electorate change beyond evaluation. Existing D11
membership-ending/future-roster behaviour stays; already-frozen roots and proofs
remain unchanged. A frozen unit with no authorised active account has no person
to notify. Do not introduce the deferred contract while implementing publication.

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
   actual admin relation under its shared row lock.
5. Revalidate stored content, static schedule ordering and publication/replay state.
   An authorized historical replay preserves its original evidence and notices.
6. For a first publication, set authenticated actor context and execute the single
   DRAFT → PUBLISHED update. Read its trigger-created journal row in the same
   transaction; retain its persisted timestamp as the sole publishedAt source.
7. Validate the future window and determine final eligible recipients against
   that timestamp in SQL. If validation fails, roll back status and journal.
8. Insert duplicate-safe notices with same-motion publication references and
   commit status, journal and fanout together.

Keep all waits bounded by existing Core transaction/server timeout policy. No
transaction or account lock spans network/chain work. Failure to create any
required journal/notice rolls the entire publication back.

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
| Concurrent publication | One publication journal row and notice set; truthful no-op replay |
| Replay after dates become historical | Preserve original evidence/notices; no new window or recipients |
| OPEN/terminal or legacy unknown publication | Explicit agreed conflict/read-back behavior; no reopening or invented time |
| Missing/invalid stored content/policy/window, including <30 scheduled minutes | No partial publication or silent repair; minimum is not a reading delay |
| Preliminary clock passes, trigger timestamp reaches/passes opensAt | Refuse and roll back status, journal and all notices; do not backdate evidence |
| Authenticated publication actor | Journal actor equals the real publisher; request-body actor spoofing is rejected |
| Co-owners, tenant fallback, temporal/erased memberships | Correct reviewed recipient set and duplicate-safe rows |
| Membership starts/end changes while locks wait | Complete sorted account lock set and final-time eligibility |
| Empty audience at publication | No fabricated eligibility; later freeze still validates roster |
| Journal/notification/storage failure | Complete transaction rollback; no success/announcement |
| No actual status change or publication replay | No extra journal row or notification |
| Legacy PUBLISHED without publication evidence | Existing freeze remains available; no fabricated history or extra opening gate |
| Publication notice link | Same motion's publication journal row; no arbitrary transition reference |
| Published-field edit or return-to-draft attempt | Rejected by service and database protections |
| Freeze/queued erasure/admin revocation/completion races | Bounded waits and correct serial outcome without deadlock |
| Legacy records, migration and seed fixtures | Preserved history; no forged metadata or production bypass |
| Direct new non-DRAFT INSERT | Database rejects it; only genuine existing legacy rows retain unknown publication history |
| Public DTO/log output | Actor/recipients excluded; existing retention/redaction rules preserved |

## Review and implementation sequence

1. Record decisions on #168 or the docs-only proposal PR.
2. Oleksandr accepts publication endpoint/DTO/error/replay behaviour. Per-membership
   audience and atomic storage are agreed; notification presentation/read-state
   and push consumer work are deferred to #194/#201, not a storage blocker.
3. Retain Mikhail's confirmed D1/I1-scope/opening answers and the October 14 I1
   agreement. Integrate the merged #177 journal, including its trigger
   timestamp and actor helper. Any further shared
   amendment requires its own authorized review; this note does not amend the RFC.
4. Prefer the focused journal foundation first, then finalize the additive Core
   publication/fanout migration and legacy/fixture rollout plan. Next,
   implement transaction/service/database protections on a focused Core branch.
   Reuse #159's accepted foundation after merge or through a reviewed stack.
5. Run focused domain/concurrency/schema checks, then `make test-core`,
   `make test-core-db`, TypeScript, migration/drift and diff checks. Verify the
   agreed frontend consumer behavior before registering the public handler.

Due-opening selection/scheduling, OPEN worker activation, voting/withdrawal,
SEAL/CANCEL/results and profile extensions remain separate slices. Publication
creates no roster snapshot, OPEN command, VMS credential or provider request.
