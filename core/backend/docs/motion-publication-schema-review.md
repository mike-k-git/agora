# Publication schema review — #233 / #168 / #169

21 October; reviewed implementation baseline `a3e31da`, main `fdd8c4a`.
This is an author-side engineering assessment, **not independent approval or
permission to deploy**. The follow-up changes only Core documentation and the
test-only SQL/acceptance suite. No production Prisma migration or runtime wiring.

## Owner response and current prerequisite — 21 October

Correction to earlier status reports: [Mikhail's 13:44 review](https://github.com/mike-k-git/agora/pull/233#pullrequestreview-5600696777)
explicitly accepts all four requested schema points: journal format/fence,
same-motion canonical notice references, tenure identity guard, and per-recipient
validation/SHARE lock/partial index. The 13:18 operating-envelope comment was not
the last word on schema review. This is conditional acceptance, not blanket
approval of later heads, production promotion or consumer/privacy acceptance.

The one requested prerequisite before migration is **one eligibility definition
for publication and roster freeze**. The follow-up extracts membership-level
`src/modules/motions/eligibility.ts`. Freeze executes that parameterised SQL;
`tests/helpers/publication-sql.ts` renders the SAME definition into the candidate
recipient function using fixed internal identifiers. The `.sql` fixture is now
a template, not a standalone install script; all test upgrade paths use the
renderer. No runtime filesystem read or new DB function dependency is added to
freeze. Existing candidate recipient guards/locks call that rendered function.

Notices keep one row per eligible membership, while freeze projects distinct
unit/account pairs in stable order. Sampling is still caller-owned: actual
journal time for notices versus freeze time for the roster, including native
SQL start-inclusive/end-exclusive boundaries. Shared policy does not mean the
audiences at two different times must match. #224 remains deferred; it must
change this common rule rather than only one consumer.

This is an author implementation of the prerequisite for re-review, not an
assertion that Mikhail reviewed the new extraction. Production representation
must preserve the single source and verify any emitted migration/function body
against it; do not promote the template verbatim or introduce an independently
maintained SQL copy. Retention stays with Eduardo/#204; legacy 409/actual consumer
acceptance stays with Oleksandr. Profiling remains deferred to the accepted
envelope/host trigger; the review points to repeated whole-audience per-notice
validation as the first place to investigate then, not permission to drop it.

## Findings and candidate fixes

1. **Legacy I3 NULL escape.** `motions.status` is nullable. A legacy PUBLISHED
   motion without DRAFT -> PUBLISHED history could change to NULL, then change
   content with the old guard no longer armed. Reject NULL as well as preparation
   destinations once content is protected. Do not rewrite existing legacy NULLs.
2. **Recipient identity is more than a membership UUID.** The notice FK retained
   its membership, but did not stop that tenure being reassigned to another account
   or unit. New candidate guard preserves id/user/organisation/unit for a membership
   referenced by a linked publication notice. Role/date changes and D11 ending a
   tenure remain permitted. A partial recipient index supports the guard lookup.
   Notice construction takes a membership SHARE lock: FK KEY SHARE alone does not
   block a non-key user reassignment. The concurrent test waits, commits publication,
   and checks that the waiting reassignment is refused against committed evidence.
3. **Early constraint evaluation.** `SET CONSTRAINTS ALL IMMEDIATE` could validate
   complete fanout and then allow an extra same-organisation, ineligible recipient
   to be inserted under the still-current construction fence. Each linked INSERT
   now validates recipient eligibility at the referenced journal timestamp too.
   Deferred set comparison still detects missing recipients, including all-or-none
   failure; uniqueness still prevents duplicate recipients.
4. **Canonical notice evidence.** A linked notice could permanently store a wrong
   `created_at` or payload motion ID. INSERT now requires exact PostgreSQL journal
   time and exactly `{ "motionId": <referenced motion UUID> }`. New unlinked rows
   cannot masquerade as publication notices by INSERT or type relabelling. Genuine
   old unlinked notices are not backfilled, and their unrelated read updates remain
   possible. Generic title/message remain repository-owned, not copied motion text.

The first four regressions were run against the old SQL and all failed with
missing expected rejections, not setup/import errors. Two additional regressions
cover the concurrent identity race and legacy notice relabelling. Full follow-up
verification passes: 231 API/unit and 207 DB tests (28 isolated publication cases),
both TypeScript checks, 12 deployed migrations, build, validation and no deployed-
schema drift. Ordinary regressions still use the deployed schema; this is not
full-suite production guard/migration compatibility. See `motion-publication-candidate.md`.

## Completion evidence: retain the distinction, qualify the guarantee

- `publication_format = 1` identifies the new construction/validation format.
  Its commit implies the candidate's status/journal/notices transaction passed
  its constraints under supported writers. It is **not** a user-visible receipt,
  cryptographic proof, mail/push delivery acknowledgement or a new authority token.
- NULL format/fence means fanout is unknown for old journal rows. Zero notices by
  itself is ambiguous: legitimate new empty audience versus historical missing
  evidence. No backfill may relabel that unknown state as completed.
- The fresh UUID plus transaction-local GUC is an accidental-misuse guard, not a
  security boundary. A database role able to read the fence and forge settings can
  impersonate construction context. Runtime grants/#181 and owner/restore controls
  are separate. This review does not claim to solve arbitrary database-owner SQL.
- The candidate performs one publication and its fanout immediately in one bounded
  transaction. A future bulk publication implementation must explicitly design
  nested/multiple construction contexts rather than assume the single GUC stacks.
- Supported membership writers take the organisation boundary; D11 and publication
  serialize on sorted account locks. The extra membership SHARE locks follow those
  locks before notice insertion. No network I/O or worker scheduling is introduced.
  Arbitrary direct membership SQL that ignores that protocol is not accepted as a
  supported writer merely because individual row guards exist.

## Retention: real-user blocker, not an implicit forever policy

Current D11 (`auth/repository.ts`) pseudonymises the account and ends retained
tenures; it does not delete notifications or rewrite journal actors. The candidate
preserves generic notices, recipient tenure associations and `readAt`; these remain
potentially personal data even without names/email. Real D11 tests still must pass
with the identity guard. A later #224 change must not silently change this audience
or historical associations.

The prototype forbids deletion/relinking of linked notices and thereby obstructs
hard deletion of referenced memberships, journal rows and motions through existing
NO ACTION FKs. That is deliberate test evidence preservation, **not approval for
indefinite production retention**. There is no implemented expiry, erasure of read
state, retention-exception workflow, or post-expiry replay contract.

Before real data (#204), owners must decide and implement:

- retained fields and purpose, maximum notice/read-state lifetime, whether D11 ends
  notice visibility or accelerates deletion, and treatment of backups/restores;
- whether journal evidence outlives personal notice/read-state rows; any approved
  purge must retain a completion classification so replay never regenerates the
  original audience from changed memberships;
- a narrowly authorised, audited retention operation if deletion is allowed, with
  SQL guards revised deliberately rather than disabled by ordinary cleanup;
- disclosure/access/restore controls and tests proving expired/erased personal
  notifications cannot reappear or transfer to a replacement tenure/account.

`DATA_RETENTION.md` currently restricts environments to synthetic data and requires
joint Core/VMS/infra replacement policy approval. This note does not amend that
policy or choose a retention duration. #194/#201 list/read/push must reauthorise the
recipient and cannot broadcast personal notices on an organisation channel.

## Retention owner response — 21 October (proposed, not implemented)

Eduardo [proposes](https://github.com/mike-k-git/agora/issues/204#issuecomment-6319167719)
keeping notices/read-state while the account exists, for unread-state UX, and
deleting both on D11 with a privacy disclosure. This supplies a proposed lifetime
and erasure direction; it is not a legal finding, joint policy approval, or an
implemented exception to the current linked-notice deletion guard.

Core's [technical response](https://github.com/mike-k-git/agora/issues/204#issuecomment-6320260089)
asks to preserve no-regeneration and restore guarantees. A recreated notice still
links a potentially identifying tenure/account to motion eligibility, even with
no read-state and no ability to sign in. Existing retained history does not make
that row non-personal or justify recreating an erased row. Completion evidence
must outlive any authorised notice deletion so replay returns unchanged without
reconstructing recipients. Initial exact-audience construction and later narrow,
audited D11 deletion need explicitly different schema rules/tests.

Erasure must cover the subject's retained memberships, not just current tenure.
A restore can reintroduce notices/read-state from a snapshot, so quarantine must
reapply newer erasures/purges from the external authoritative erasure journal
before serving data, alongside the existing Core/VMS restore requirements.
Atomic erasure, crash/replay, completion-after-purge, backup/WAL expiry and restore
tests remain unimplemented real-user gates. Neither RFC D11, DATA_RETENTION.md nor
the privacy policy is amended here to present the proposal as already accepted.

## Replay and legacy disposition

| Stored state | Candidate outcome | Reason |
| --- | --- | --- |
| DRAFT, valid ordinary complete content | New atomic publication | Actual journal time and >=30-minute stored window validated |
| PUBLISHED, exactly one format-1 publication | Authorised unchanged 200 | No notice regeneration; valid for zero audience or after opensAt |
| PUBLISHED, no publication journal | Authorised 409; metadata time stays unknown | No fabricated history |
| PUBLISHED, old journal with NULL format | Authorised 409; recorded time remains readable | Time is known, delivery completeness is not |
| OPEN/sealing/terminal | Authorised 409; read current state | Never republish an advanced lifecycle |
| Inaccessible/non-admin | Indistinguishable 404 | No publication-state disclosure |

The old-journal 409 is a recorded **Core default awaiting consumer agreement**,
not an RFC migration repair. Unknown legacy fanout is not an invitation to resend.
Freeze retains its existing PUBLISHED boundary, including for legacy motions with
no publication evidence. Existing legacy short/nullable records are not rewritten;
incompatible preparation records require explicit repair before publication.

## Promotion checklist / requested owner review

Not ready to promote the SQL into Prisma migrations solely on these tests.

1. Core/schema review (#169/#233): four points conditionally accepted as recorded
   above. Retain owner re-review of the shared eligibility extraction before
   migration, not another blanket request to approve the already answered points.
   Keep the accepted operating envelope; deployment cost/profiling follows its trigger.
2. Product/privacy owners (#204): settle notice/read-state retention and supported
   purge/restore behavior above. Evaluation synthetic data does not waive the gate
   for real-user launch. No new fixed reading delay or #224 change is proposed.
3. Frontend consumer (#159/#169): verify strict `{}`, common DTO/null timestamp,
   unchanged replay, legacy/advanced 409 and read-after-ambiguous-result UX. No reply
   is not acceptance; separate #194 UI/push delivery remains later.
4. After schema decisions, represent fields/relations in Prisma; translate reviewed
   test SQL into a bounded production migration. Lock/index/FK scans and rollback
   on DDL failure need production-sized evidence, not just empty-database success.
   A failed upgrade rollback is distinct from undoing an already committed upgrade.
5. Adapt ordinary fixtures through genuine DRAFT -> publication -> later lifecycle
   setup. Seed historical exceptions in a pre-upgrade schema and then migrate them.
   Do not disable production guards or invent a legacy bypass flag. Run all DB
   regressions with the new migration installed, plus combined erasure/delivery
   completion tests, Prisma no-drift and consumer acceptance before composition.

This assessment does not approve a merge, production migration, route registration,
signer/worker activation, retention policy or independent PR review.
