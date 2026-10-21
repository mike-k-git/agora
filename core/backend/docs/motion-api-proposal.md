# Core motion API proposal — #157 / #132

**Status: Core implementation defaults recorded 21/10; consumer acceptance pending.**
The defaults below unblock the inactive candidate, not runtime registration.
Frontend may flag concrete incompatibilities by end of 22/10 (Berlin); no reply
is not frontend acceptance. It does not add public routes or authorize workers.
Core-internal persistence and a candidate service/serializer/HTTP plugin can be
developed and exercised through explicit isolated test composition during review.
Neither `buildApp` nor `index.ts` registers the candidate routes in normal runtime
until the interface is accepted. `CONTRACTS.md`, frontend/VMS code and shared
fixtures remain unchanged until their owners agree the relevant boundary.

**Current sequencing: legacy first.** #158 is a later extension, not a dependency
of these legacy APIs or the subsequent legacy publication/opening flow. Earlier
discussion requiring profile metadata in the first draft API is superseded.

## References and preserved rules

- [#157](https://github.com/mike-k-git/agora/issues/157): first motion API slice.
- [#158](https://github.com/mike-k-git/agora/issues/158) and
  `voting-rule-profiles-adr.md`: later abstention/action-policy extension proposal.
- RFC I3/I4 and D1-D5: publication immutability, opening-time roster freeze,
  headcount quorum, one vote per frozen unit, YES/NO and withdrawal.
- `core/backend/docs/vms-delivery-design.md`: fenced delivery and pending states.
- `contracts/vms/0.5.0/`: accepted OPEN/erasure contract, unchanged by this proposal.
- Current consumers: `core/frontend/src/app/api/motions/route.ts`,
  `[motionId]/route.ts` and `[motionId]/vote/route.ts`.

## Proposed creation and read shape

First implementation supports ordinary **drafts**, without amendments or
attachments. Frontend must not advertise publication until its later slice exists.
The first public request/response carries no profile selector or configurable
action/attendance fields. It uses the accepted legacy semantics. Reject unsupported
fields rather than silently drop them. A profile registry/migration is not needed
for this slice; the internal repository remains usable unchanged.

```http
POST /motions
Authorization: Bearer <Core access token>
Content-Type: application/json
```

```json
{
  "organizationId": "00000000-0000-4000-8000-000000000001",
  "title": "Install a bike rack",
  "description": "YES approves the proposed installation; NO leaves the courtyard unchanged.",
  "voteType": "OWNER_VOTING",
  "quorumThreshold": "0.5000",
  "passingThreshold": "0.5000",
  "opensAt": "2026-11-01T12:00:00.000Z",
  "closesAt": "2026-11-03T12:00:00.000Z"
}
```

Core generates the motion ID, derives the actor from authentication, persists
`DRAFT`, and returns `201` with the saved motion metadata. A proposed detail DTO
uses those fields plus `id`, `status`, `createdAt`, `updatedAt` and nullable
`publishedAt`. Audit actor,
ballot data, eligibility, delivery diagnostics and amendment metadata are not
automatically exposed by the internal persistence record.

```http
GET /motions?organizationId=<uuid>&scope=drafts|active|past
GET /motions/<uuid>
```

- List returns ordered motion summaries for one explicitly selected organization;
  no missing-context fallback to a first organization. Default `active` is proposed.
- `drafts`: admin-only `DRAFT` / `IN_PROGRESS`; residents receive no preparation rows.
- `active`: `PUBLISHED`, `OPEN`, `SEAL_IN_PROGRESS`, `SEAL_FAILED` (recovery remains visible).
- `past`: the four closed/cancelled outcome states.
- Detail authorizes using the motion's actual organization; foreign/inaccessible
  motion and draft IDs are indistinguishable from missing IDs (`404`).
- Organization access comes from current temporal membership or independent admin
  standing. Future membership starts and ended memberships grant no current access.
- An erased account has no read or mutation authority. Draft creation checks active
  account/admin authority inside the same bounded transaction as its insert.
- The list returns `{ items, nextCursor }`, never a silently truncated array.
  UUID-ascending order is deterministic, not chronological. Default limit is 50,
  bounded to 1–100. Pass the opaque `nextCursor` back as `cursor`; null means end.
  Each cursor is versioned/bounded and checked against actor/organisation/scope;
  it is not signed authority, encryption or a consistent database snapshot.
  Changing page size is allowed. Every page rechecks current visibility. An
  insert behind the cursor or a concurrent lifecycle change can change the set;
  restart listing for a fresh view. Deleting the boundary row does not break paging.

The current candidate metadata DTO is deliberately small and identical for create,
list and detail: `id`, `organizationId`, `title`, `description`, `status`, `voteType`,
both canonical threshold strings, `opensAt`, `closesAt`, `createdAt`, `updatedAt`,
and `publishedAt`. The latter is the earliest recorded DRAFT-to-PUBLISHED journal
timestamp, or null for preparation/legacy rows lacking evidence. It is never
guessed from creation/update dates. Future #168 publication evidence must retain
the same canonical timestamp; this read does not implement publication.
No audit actor, unit choices, eligibility, turnout, delivery history or profile data
is exposed. This is not a drop-in replacement for the current frontend's richer
`MotionSummary` / `MotionDetail`; Oleksandr must accept the shape/adaptation before
activation. The defaults above replace the former limit-only array proposal;
the BFF needs to consume the explicit page envelope and continuation value.

Candidate handlers use existing Core bearer/active-account authentication and
`{ detail }` errors, with `Cache-Control: no-store`. They reject unsupported fields
including `publish`, `ruleProfileId`, amendments and client-owned actor/status.
Dates are UTC ISO strings converted to domain Dates; excess ratio precision is
rejected. Stored incomplete/invalid metadata yields a sanitized error rather than
inventing timestamps, rounding rules or pretending it is a complete motion.

### Implemented candidate delta — #188 scheduled minimum

New draft writes now require at least 30 scheduled voting minutes; equality
passes, 29:59.999 fails, and longer windows remain allowed. The rule is enforced
both in domain/repository validation and before candidate HTTP persistence.
It does not consult the current clock, extend dates, create a reading delay or
promise 30 usable minutes after OPEN confirmation. Existing shorter-window
metadata remains readable and is not rewritten.

HTTP retains the existing UTC timestamp syntax/conversion rather than introducing
an unaccepted millisecond-only restriction. Before Date conversion, decimal tails
beyond milliseconds are compared exactly at the minimum boundary, so a slightly
shorter interval cannot round/truncate into an accepted 30 minutes. Stored/returned
Date precision remains milliseconds, as in the original candidate.

PATCH is implemented in the inactive candidate as specified below. Publication
and runtime registration remain separate; publication must also validate its
full stored window, including older short-window drafts.
#224's changed erased-owner electorate is deferred beyond evaluation; existing
D11 erasure/freeze behaviour remains. Auth improvements under #219 are parallel.

Proposed input errors: `400` for invalid dates, ordering, text, ratio encoding,
unknown fields or unsupported input; `401` for missing/invalid account authority;
`404` for an inaccessible organization/motion; existing retryable lifecycle
contention remains `503`. These classifications are wired only in the candidate.

### Implemented candidate delta — partial PATCH / 21 October defaults

`PATCH /motions/:motionId` accepts a strict nonempty subset of `title`,
`description`, `voteType`, `quorumThreshold`, `passingThreshold`, `opensAt`,
`closesAt`. Nulls, lifecycle/identity/creator/organisation/publication fields,
amendments, attachments and revision/precondition fields are rejected. Return
200 with the common metadata projection; `Cache-Control: no-store` throughout.

The target must be an ordinary DRAFT with recorded creation/update timestamps
and no clause, proposed clause, attachment, cancellation metadata, status history,
snapshot or delivery commands. The creator need not be the
editing admin. Inaccessible/non-admin targets return the same 404; an authorised
non-DRAFT/unsupported ordinary edit returns 409. Empty/invalid input or a merged
window below 30 minutes returns 400. No schedule extension or reading delay.

Lock order is shared organisation roster boundary -> motion FOR UPDATE -> actor
shared lifecycle lock -> admin row FOR SHARE. Creation remains actor -> admin:
it locks no existing motion. Editing checks authority and DRAFT after waits and
holds these locks through commit. This follows the existing-motion order, not
an actor-first update that could invert publication/freeze. Erasure itself takes
no motion lock. #168 must use the same motion serialization boundary.

Merge only supplied fields with locked stored state and validate the whole draft.
HTTP fractional date tails are retained until this check; untouched DB date tails
are read at microsecond precision, not rounded to JS milliseconds first. Input
dates retain the existing conversion to millisecond Date storage when changed;
the actual converted replacements are also checked against untouched DB tails,
so the persisted interval cannot fall below the minimum. Untouched timestamps
are not rewritten. Short legacy drafts remain readable and
may be repaired by a valid date edit. A title-only edit does not bypass their
invalid scheduled window.

Serialized saves are last-write-wins for overlapping fields; disjoint patches
retain both changes. This is not stale-form rejection. `updatedAt` is metadata,
not a revision token. Same-value saves leave it unchanged; real changes preserve
identity/creator/creation date and set update time. Saving never adds a status
transition, notice, roster or VMS command. After an ambiguous response, re-read
the same draft; do not auto-replay a stale full form or create another draft.

## Resolve the five consumer mismatches

1. **Percentages.** Display percentages in the UI; send exact canonical four-decimal
   ratio strings at the BFF/Core boundary. `66%` is `"0.6600"`. Passing threshold
   is greater than zero and at most one; quorum is zero through one, matching the
   existing serializer. Reject excess precision rather than silently round. The
   BFF maps its presentation `orgId` / `motionType` to `organizationId` / `voteType`.
2. **Passing rule.** Require an explicit per-motion passing threshold. The accepted
   engine compares `YES >= threshold * (YES + NO)` after quorum. `"0.5000"` lets a
   tie pass: label "at least 50%", not "strict majority". Rounded decimal percentages
   are not exact rational fractions such as two-thirds. Changing this rule requires
   a separate joint contract decision.
3. **Abstention and actions.** This legacy slice accepts YES/NO and separate
   withdrawal, which is excluded from participation/tally. The live UI must not
   offer unsupported `ABSTAIN` or silently translate the mock's participating
   abstention into withdrawal. #158 later adds genuine abstention and configurable
   actions through a jointly accepted profile contract. It does not block the
   legacy journey. Current VMS actions are OPEN-lifecycle gated and recheck user-token
   expiry after acquiring the motion lock. Under the overall-close policy accepted
   on [#158](https://github.com/mike-k-git/agora/issues/158#issuecomment-6040303538),
   the later Core signer bounds `exp` at or before `closesAt - 30 seconds` and refuses
   issuance or fresh-token retries at/after the conservatively rounded effective
   deadline. VMS then rejects cast/withdraw checked after `closesAt`, even if sealing
   is delayed or fails. This is an authorization-recheck boundary, not a guarantee
   that database commit finishes before close. This draft/read slice issues no
   capabilities and activates no ballot path. Independently committed UTC cutoffs
   and separate action cutoffs remain deferred. Attendance remains independent of
   ballot participation.
4. **Selected unit.** Browser/BFF may keep active unit selection in its session, but
   BFF-to-Core ballot requests must name the unit explicitly. Core verifies the
   authenticated account's frozen authorization. It never derives a first unit,
   votes all owned units automatically or grants a ballot solely for admin status.
   Later read DTOs should expose per-unit current choices/eligibility for authorized
   units; selected-unit `myVote` / `isEligible` remain presentation derivations.
5. **Organization.** Creation/listing name the organization. All-building views can
   aggregate explicitly authorized scoped requests until a reviewed aggregate
   endpoint exists. A client-selected organization is context, never authority.

## Later slices, not part of the initial draft/read foundation

- Atomically create-and-publish if approved and publish an existing draft; freeze
  content/rules after publication. Freeze roster + enqueue OPEN at the opening
  boundary, not when first published. No HTTP/anchoring inside the transaction.
- Runtime scheduler and existing OPEN worker; keep `PUBLISHED` until fenced,
  validated success. Reads never trigger opening. #155 is a provider activation
  prerequisite; failures remain honest pending/operator states.
- Ballot/withdraw, SEAL, CANCEL, tally and receipt contracts with provider/consumer
  acceptance. Reuse existing lifecycle values. #158 separately scopes any new
  profile request/commitment/verifier fields; the existing VMS interface remains
  unchanged until accepted. No broad credentials in the BFF. Older ambiguous
  OPENs remain relevant to CANCEL.
- In the later #158 extension, persist profile selection before claiming it in
  DTOs and commit complete effective rules before enabling new-profile motions.
  A migration must explicitly preserve existing motions as legacy. A future
  optional selector can keep old requests without a profile legacy-compatible;
  explicit unknown profiles are rejected. This does not gate legacy publication.
- Publication notifications, amendments, attachments, profile and GDPR follow-ups
  each need their own scoped implementation and acceptance.

## Review requested

### Candidate verification — 21 October

On main `b087bc2` plus this candidate, in Node 24.18.0 tools and disposable
PostgreSQL 18.6: **41 focused domain/HTTP/database tests, 231 API/unit tests and
179 database tests pass**, with no skips. Production/test TypeScript checks,
production build, all 12 existing migrations, schema validation and no drift
pass. Whitespace/scope checks pass. SQL inspection confirms the existing motion,
journal and two erasure cleanup guards are enabled after the suites/controls.

New acceptance includes the Core-level step-4 create/edit/read/page/privacy flow,
strict PATCH errors, same-value saves, non-creator admin editing, ordinary-target
guards, legacy-window repair, cursor context/end/deleted-boundary/revoked-access
cases, known/unknown publication time, actual edit/edit waits, simulated publication
in both row-lock orders, and real D11 erasure in both lifecycle-lock orders.
The publication scenarios model the future transaction; they are not acceptance
of an implemented publication route or notice fanout.

Two additional precision controls run only in disposable container copies:
removing the converted-window check makes the precise-window regression fail;
removing the stored-tail-aware no-op handling also makes it fail. The unchanged
candidate passes. No production schema/guard or source is changed for controls.
Earlier test-only TypeScript loop inference and wait-graph synchronization issues
were corrected before the complete green rerun; no failed case is skipped.

Not run: browser/BFF consumer, gateway/WAF or live-VMS flow. There is no new
migration, public registration, publication route, ballot signer or worker
activation. Test evidence is not frontend approval.

Oleksandr: confirm input/DTO names, organization selection, decimal presentation,
draft/list partitions, selected-unit presentation and withdrawal UX. Identify any
DTO fields the first non-mock draft/read screen requires. Candidate schema wiring
uses the recorded defaults now; this request gates consumer acceptance/activation,
not further internal implementation.

Mikhail has confirmed the unchanged ratio/headcount, threshold comparison and
ordinary-draft boundary on #157/#159. New-profile decisions on #158 are reviewed
separately and do not block this interface review. This motion slice does not
itself change VMS implementation/fixtures.

Before registration, exercise the accepted BFF mapping and create/edit/read/page
round trip with a real consumer, including failed saves and privacy. Candidate tests and internal
record types are not a substitute for frontend consumer acceptance or owner agreement.
