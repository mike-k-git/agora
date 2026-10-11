# Publication compatibility and lock analysis — #168 / #169

**Status: implementation preparation, not contract acceptance.** This note
supports `motion-publication-proposal.md`. It records source/fixture findings and
maps future acceptance work. It implements no publication service or migration.
Mikhail's D1/I1-scope/opening answers are recorded in the proposal. The remaining
frontend, #170 I1-exception and journal integration decisions are still gates.

## Baseline and limits

Reviewed the Core tree inherited from main `0f5b694`, the #169 proposal at
`f3e26fe`, #159's candidate code at `dc23111`, and #167's pending recovery slice
at `0ebf8a3`. Candidate #159/#167 paths are not assumed to be merged or registered.
The journal-backed direction below records Core's
[#170 response](https://github.com/mike-k-git/agora/issues/170#issuecomment-6112046305)
after Mikhail's #169 review; it is not a claim that a journal exists in this baseline.

This is a schema/source/fixture assessment, not an inventory of a deployed
database. No application database or real personal data was queried. Existing
test results are not new publication acceptance evidence.

## 1. Observed lock paths

Paths below are relative to `core/backend/` unless a PR is named. `U` means user
lifecycle rows, sorted by UUID when a set is acquired; `M` means a motion row;
`O` means organization membership advisory coordination, not the organization row.

| Operation | Observed sequence | Source/qualification |
| --- | --- | --- |
| Roster freeze | O(shared) → M(update) → U(shared, sorted) → snapshot/command writes | `src/modules/motions/repository.ts`; candidate users currently selected at caller-supplied `frozenAt` |
| Membership assignment/update | O(exclusive) → actor/target U(shared, sorted) → membership-identity advisory lock → membership write | `src/modules/memberships/repository.ts` |
| Invite claim | O(exclusive) → claimant U(shared) → membership-identity lock → invite/membership writes | `src/modules/invitations/repository.ts` |
| D11 erasure | target U(exclusive) → credential/admin/invite/request cleanup → membership end → event/delivery writes | `src/modules/auth/repository.ts`; no O or M lock |
| Draft creation (#159) | actor U(shared) → actual admin row(shared) → insert a new motion | Candidate `catalog-repository.ts`; this is not an existing-motion mutation pattern |
| OPEN completion | M(update) → command(update) → attempt/receipt/domain completion | `src/modules/motions/delivery-repository.ts`; no account lock or network work in the completion transaction |
| Outbox claim/dispatch/completion | job row → attempt/lease operations | `src/modules/delivery/outbox.ts`; domain transitions are composed with M first |
| Operator recovery (#167) | request advisory lock → job row → audit insert | Pending `recovery-repository.ts`; no later M/account acquisition |
| Unit create/update/delete | actor U(shared) → unit insert/update/delete or reference checks | `src/modules/organizations/repository.ts`; these paths do not acquire O |
| Organization name/address update | actor U(shared) → organization row update | Same repository; distinct from O advisory coordination |
| Organization onboarding approval | reviewer/requester U(shared, sorted) → request claim → new organization/admin insert | `src/modules/organization-requests/repository.ts`; creates a new organization, not an existing-motion publication |
| Invite create/revoke | actor U(shared) → invite write | Invitations repository; creates no roster membership until claim |

### Implicit and proposed edges

Foreign-key checks matter alongside explicit locks:

- Existing notification insertion references `memberships(id)` through
  `notifications_recipient_membership_id_fkey`. Include its referenced-row lock
  interaction with membership writes/deletes in the fanout acceptance.
- Existing roster writes reference units and account authorizations. Unit writes
  are actor-first and outside O, so O alone does not stabilize every unit field.
  Supported unit updates change name/number, not organization/identity. New units
  have no eligible membership until an O(exclusive) membership writer commits.
- The publication journal row will reference the existing motion and publishing
  actor. New notice links/uniqueness and the journal insertion mechanism introduce
  additional FK/index interactions which cannot be proved until specified.
  Review any journal trigger/helper for hidden late domain/account acquisitions.
- There is no general registered admin-revocation API in this reviewed tree.
  #159 tests revoke an admin row directly. A future production revocation writer
  must have an explicit compatible account/admin lock order; a direct-SQL fixture
  is not proof of every possible administrative writer.

Retain O → M → sorted U (including the actor) → admin-authority check as the
publication candidate. Do not derive existing-motion mutation order from the
actor-first draft insertion helper. Do not introduce pre-user membership/unit
row locks without reviewing the actor-first writers and FK behavior above.
Recovery's request/job locks must remain a separate branch with no late domain
lock acquisition. Future cancellation/publication writers must respect the
domain-before-command order used by completion.

## 2. PostgreSQL wait evidence and its limits

Three disposable PostgreSQL 18 probes used scratch user/motion tables and
separate transactions, not the unimplemented publication function. They used
Core-like 3-second lock/4-second statement bounds and accelerated deadlock
detection. All probe containers/data were removed.

| Probe | Observed result | What it establishes |
| --- | --- | --- |
| Existing shared user holder, queued exclusive erasure, another shared request | The compatible shared request was granted; the transactions completed | Do not assume that every queued exclusive row request blocks every later compatible share |
| Exclusive user holder, queued exclusive erasure, later shared request | The later share was blocked by the queued erasure; after erasure updated the row it read the erased state | Queue-sensitive wait chains are real; polling only an original holder can miss an intermediate blocker |
| Organization/motion before user, with concurrent freeze-like and erasure-like transactions | The tested sequence completed without deadlock; the later account read saw erasure | Post-wait authority must be rechecked; the candidate ordering avoids the reverse edge in this particular sequence |

An initial probe incorrectly assumed the compatible-share case must queue and
fail; that assumption was rejected by observation. No unconditional actor-first
deadlock claim is made here. Consistent ordering still reduces cross-operation
reasoning, but neither this small probe nor a source-level order list proves the
complete notification/publication graph safe. Real repository concurrency tests
must include the final FK/index operations and supported writer behavior.

### Deterministic concurrency-test requirements

Use held row/advisory locks and `pg_blocking_pids()`/`pg_stat_activity` to establish
the intended wait point before releasing work. Do not use a sleep as evidence
that authority was checked or a lock was acquired. Track pending operations and
settle them before returning their pool connections. Count the relevant waiter
set or inspect the full blocker chain when an erasure is queued behind another
holder; one PID is not a universal wait-graph oracle.

Candidate account discovery must be conservative. A membership that starts while
locks wait can become a final recipient even if it was initially inactive.
The actor and all accounts that may qualify at final sampling must already be in
the sorted lock set. Prefer deriving the superset from stable organization
membership associations, then applying dates/active-account rules at the final
database timestamp. Do not copy freeze's current `frozenAt`-filtered candidate
query into a publication operation whose timestamp is sampled later.

## 3. Legacy persistence and migration hazards

Observed schema:

- `Motion` has nullable content, vote type, thresholds, dates, organization and
  actor/timestamps. It has no publication event or `publishedAt`.
- Existing immutability triggers protect frozen roster/command identity and
  receipt evidence, not the original motion content. They are not I3 protection.
- `Notification` has an optional membership recipient, unconstrained string
  type/body/payload, mutable `readAt`, and no publication reference or publication
  fanout uniqueness. There is no registered Core notification list/read API in
  this baseline.
- Normal erasure pseudonymizes users, removes current admin authority and closes
  memberships. It does not delete memberships or rewrite historical motion
  attribution. New publication evidence/notices must preserve that behavior.

### Required compatibility classes

| Class | Migration/operation requirement to settle |
| --- | --- |
| Valid editable DRAFT | Preserve content; later publication validates the locked persisted record and creates new evidence/notices |
| Incomplete/invalid DRAFT | Preserve the draft; refuse publication without repair/rounding/schedule shifting |
| IN_PROGRESS with unknown preparation history | Preserve it; do not manufacture completion or silently publish it |
| Legacy PUBLISHED/OPEN/closed/cancelled, no publication transition | Keep original fields and unknown publication time; never infer actor/time from creation, update, freeze or anchor data; preserve the existing PUBLISHED freeze gate |
| Legacy frozen snapshot/command/receipt | Leave identities, policy, roster and delivery evidence byte/semantically unchanged; allow permitted existing lifecycle completion |
| Legacy noncanonical/invalid policy value | Do not globally cast NUMERIC to a four-decimal type, round it or prevent necessary legacy lifecycle handling via an indiscriminate new check |
| Legacy notification without publication link | Keep its recipient/content/read state; do not associate it with an inferred motion publication |
| New publication path | Establish one canonical DRAFT → PUBLISHED journal row and fanout atomically; prevent new writes from masquerading as legacy unknown history |

The proposal's nullable `publishedAt` is truthful only for otherwise valid readable
metadata. It does not authorize fabricating missing title/dates to make an
incomplete legacy row pass #159's serializer. Existing sanitized invalid-storage
behavior remains a separate concern.

New protections must distinguish immutable content from allowed status,
`updated_at`, cancellation metadata and command completion. A blanket rejection
of all updates would break current OPEN completion; a return-to-DRAFT loophole
would defeat I3. Evidence presence must remain a permanent freeze marker after
lifecycle advancement, while legacy post-publication states need their own
explicit protection rule.

Do not globally make old nullable columns NOT NULL before classifying existing
data. Decide the new-write/legacy boundary before writing a trigger: allowing
arbitrary post-migration PUBLISHED inserts without evidence could evade the new
publication requirement. Conversely, enforcing evidence for every preexisting
row would invent history or reject legitimate legacy operations. Mikhail explicitly
confirmed that freeze's existing PUBLISHED check must not acquire a new publication
evidence requirement. A later recorded OPEN transition does not establish the
legacy publication time; reads must distinguish recorded transitions from unknown
earlier history.

### Journal integration acceptance

Core selects #170's DRAFT → PUBLISHED row as the publication evidence, replacing
the proposed separate publication table. Add acceptance for:

- Exactly one publication transition per motion, with the authenticated publisher
  and the stable database timestamp used by `publishedAt`.
- Atomic state/journal/fanout and rollback on either required insert failure.
- No journal row for a no-op status update, replay or fenced stale completion.
- Notice links identifying that same motion's publication transition; duplicate
  prevention cannot be satisfied by pointing at an arbitrary transition.
- Existing worker status changes using an empty actor, without rewriting the
  publishing actor or original publication timestamp.
- Legacy absence of history retained, with no changed roster-freeze eligibility.

Prefer journal foundation first; then the publication migration consumes the
agreed journal schema/mechanism. If the slices land in another order, specify how
genuine already-written evidence and notice references survive integration. Do
not drop evidence, keep two competing sources for new publication time or invent
historical rows to smooth the rollout. Eduardo's I1-exception decision remains
separate from Mikhail's confirmation of this slice's limited audit scope.

Before rollout, a separately authorized deployment preflight should report
aggregate counts by lifecycle/completeness/evidence class, without dumping motion
text, account/recipient identity or payloads into logs. This analysis has not run
that preflight and makes no claim about a particular deployment's data.

## 4. Existing fixture compatibility audit

| Fixture/source | Current setup behavior | Future treatment |
| --- | --- | --- |
| `tests/database/motion-persistence-contract.test.ts` | Direct PUBLISHED insert with policy/title but missing description/dates/publication evidence; fixed synthetic `FROZEN_AT` | Keep roster-specific legacy/invalid cases explicit; use approved complete publication setup for new-write cases |
| `tests/database/open-delivery.test.ts` | Policy-only direct PUBLISHED insert then freeze | Separate legacy delivery compatibility from newly published journey fixtures; preserve receipt/late-completion coverage |
| `tests/database/outbox-fencing.test.ts` | Direct PUBLISHED insertion and immutable-history cleanup | Adapt identity setup without weakening lease/history assertions |
| #156 `tests/integration/erasure.test.ts` | Three direct policy-only PUBLISHED fixtures with actual provider anchoring | Must retain erasure/replay/delayed-OPEN artifacts and isolation; decide publication setup before expanding the live harness |
| #159 `tests/database/motion-catalog.test.ts` | Creates real DRAFTs, then directly sets PUBLISHED or inserts multiple lifecycle states for visibility | Explicitly classify visibility legacy fixtures; add genuine publication cases once accepted |
| #167 `tests/database/delivery-recovery.test.ts` | Direct published/frozen fixture; changes lifecycle to test receipt/cancel-intent preservation | Preserve recovery guarantees; publication migration must allow the intended lifecycle operations without reopening content |
| Existing cleanup helpers | Remove protected history in isolated test DBs; some helpers delete motion before membership | Add event/notices to dependency-ordered atomic cleanup while restoring all triggers on failure |

Many fixtures use historical static dates, whereas new publication requires a
post-lock future window. Simply routing every fixture through a wall-clock
publisher would change the temporal scenarios or fail setup. Design separate
valid-new-publication and legacy-history fixture strategies. A production bypass
or fake publication timestamp is not an acceptable fixture compatibility fix.

`tests/database/schema-contract.test.ts` asserts the exact table/column/FK/default
inventory. Add every approved new schema element explicitly, retaining strict
assertions. Also verify append-only/fanout constraints and migration rollback,
not just ORM generation or happy-path publication.

## 5. Acceptance-to-test mapping

Paths listed as future files below are proposed, not created or implemented.

| Publication requirement | Existing reusable evidence/setup | New acceptance needed |
| --- | --- | --- |
| Invalid caller fields/content/dates/ratios | #159 `tests/api/motion-draft-input.test.ts` and serializer cases | Locked stored-record validation; publication-only future window and unsupported amendment/attachment fields |
| Auth/404 scope/erased actor | #159 catalog HTTP fixture and real JWT/auth composition | Publication endpoint classifications after fresh transactional authority checks |
| Admin revocation while waiting | #159 held `organization_admins` row test | New lock order, revocation before publication lock grant, no stale event/notices |
| Erasure before/after mutation | `account-erasure-contract.test.ts`, roster tests, #159 authentication pause | Actor plus recipient lifecycle races and correctly serialized notices |
| Temporal eligibility/co-owner/fallback | `membership-access.test.ts`, roster OWNER/TENANT fixtures | Membership starts/ends during waits; final-time eligible notice recipients and empty/multi-unit audience cases |
| Publication versus membership claim/update | `memberships.test.ts`, `invites.test.ts`, O lock tests | Stable candidate set and authoritative post-wait sampling; no partial fanout |
| Publication versus freeze/queued erasure | Snapshot pause trigger and wait helpers in roster tests | Actual publisher/freeze graph including new FK checks and queued blockers |
| Replay/concurrent first publication | Existing exact-open/outbox concurrency patterns | One immutable publication journal row/notice set; no replay or no-op transition writes after dates/memberships change |
| Late response after lifecycle advance | Existing completion/cancel-intent tests | Approved HTTP conflict/read-back behavior, original evidence intact |
| Insert failure and rollback | Existing database failure-injection/atomic cleanup patterns | Journal and each fanout failure leave DRAFT and no partial evidence/notices |
| I3 and allowed lifecycle writes | Existing snapshot/command immutability and receipt tests | Every protected motion field, no editable-state return, permitted completion/cancellation still work |
| Legacy/migration safety | Existing per-schema migration tests and strict schema inventory | Pre-migration legacy seed → migration → unchanged data/proof; bounded contention and rollback on failure |
| Journal/publication integration | #170 status-change acceptance plus existing completion fences | Same-motion publication links, one canonical record, empty worker actor, no no-op/stale rows; legacy freeze without evidence still works |
| DTO/privacy/notification consumer | #159 candidate HTTP composition; frontend mock audience inspected for #169 | Stored nullable publication-time projection, no actor/recipient leakage, agreed grouping/read-state/live notices |

Candidate future test files:

- `tests/api/motion-publication.test.ts`: domain/HTTP validation and projection.
- `tests/database/motion-publication.test.ts`: atomic publication, audience and races.
- `tests/database/motion-publication-migration.test.ts`: legacy and protection rollout.
- A Core-owned publication fixture helper after #159's accepted foundation is
  available; no edits to unrelated fixtures merely to make assertions pass.

## 6. Conditional implementation breakdown

After recorded agreement on #168/#169:

1. Finalize #170 journal integration, fanout schema and legacy/new-write boundary;
   resolve Eduardo's I1 exceptions and prefer the journal foundation first.
2. Add the publication/fanout migration against that agreed journal, with strict
   inventory/rollback/protection and merge-order compatibility tests.
3. Implement stored validation plus the bounded publication repository/service,
   with all new lock/FK effects covered by deterministic concurrency acceptance.
4. Add the approved metadata projection and candidate HTTP tests through explicit
   test composition; reuse #159 after merge or an agreed stack.
5. Complete the agreed notification consumer/presentation acceptance before public
   registration. Persistence alone does not prove UI delivery/read state.
6. Run narrow checks first, then Core unit/database, TypeScript, migration/drift
   and diff checks. Runtime opening/scheduler/provider activation remains separate.

D1 synchronous preparation and the opening boundary are confirmed; this slice's
limited audit scope is confirmed while the broader journal gap is tracked in #170.
Open decisions remain the I1 exceptions/RFC wording, journal schema/integration,
legacy replay behavior, exact wire/errors and multi-membership notification
presentation/read-state. This analysis does not remove those agreement gates.
