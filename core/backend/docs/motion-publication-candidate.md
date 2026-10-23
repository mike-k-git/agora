# Atomic publication candidate — #168 / #169

**Inactive, stacked on #159, now reconciled with main `2dcc204`.** The 23 October
local follow-up adds a versioned publication migration and Prisma representation;
see [migration preparation](motion-publication-migration.md) for exact scope,
static SQL generation/parity, rollout and remaining gates. `buildApp`, `index.ts`,
VMS, shared fixtures and infrastructure are unchanged. No runtime route, worker,
signer or deployment is enabled. Earlier counts below are historical evidence.

Schema status correction: [Mikhail accepted the four schema points](https://github.com/mike-k-git/agora/pull/233#pullrequestreview-5600696777),
conditional on one eligibility definition for notices and freeze before migration.
Mikhail subsequently accepted the extraction using `src/modules/motions/eligibility.ts`
for both. The production artifact is rendered by `prisma/publication-migration.ts`;
the test loader now reads that static migration verbatim. Retention, exact-head
migration review and actual consumer/composition acceptance remain separate.

## Candidate contract

`POST /motions/:motionId/publish`, existing bearer/active-account authentication,
strict JSON `{}`, 200 common #159 metadata including nullable `publishedAt` and
`Cache-Control: no-store`. Request actor/content/organisation overrides are refused.
400 uses the ordinary Core invalid-input detail, 401 existing auth behaviour,
404 `The motion was not found.` for missing/inaccessible/non-admin targets,
409 `The motion cannot be published in its current state.` for authorised
unsupported state/content/window, 503 bounded contention, and sanitized 500 for
unexpected storage failures. The frontend accepted this boundary; actual adapter
and flow acceptance remains separate.

New publication requires an ordinary complete DRAFT. Partial PATCH remains a
separate #159 operation. Publication validates stored text/ratios/schedule and
does not trim, round, backdate, repair or extend them. The full SQL-precision
scheduled interval must be at least 30 minutes. Actual journal `changed_at` must
precede `opens_at`. There is no minimum reading delay or promise about commit
finishing before opening. The transaction selects no roster and sends no OPEN.

## Transaction

1. Resolve organisation identity; acquire shared organisation membership boundary,
   then the motion row. Reject a stale organisation identity.
2. Discover a conservative superset of all associated membership accounts, with
   no temporal filter; include the authenticated actor and lock in UUID order.
   A future membership can qualify while waits occur. Supported membership writers
   take the exclusive organisation boundary; D11 only ends retained associations.
3. Recheck active actor and actual admin row under locks. Missing/inaccessible
   targets get 404 before lifecycle/content-specific details.
4. Validate locked ordinary draft. Execute one status-only DRAFT -> PUBLISHED
   update under the existing scoped actor helper. The real journal trigger stamps
   time and actor; neither comes from a request or a preliminary clock sample.
5. Validate actual journal time and the persisted window in SQL; select the final
   eligible membership recipients at exactly that time. OWNER selects all active
   co-owners. TENANT prefers active tenants, otherwise owners, only in units with
   an active owner. No active owner means inactive for future audiences. Admin
   authority alone supplies no notice; one account can receive several unit notices.
6. Insert generic recipient-only notices, with same-motion journal references,
   then commit. Deferred SQL validation compares the complete expected and stored
   recipient sets; failure rolls back motion, journal and all notices together.

No locks span HTTP, SMTP or chain operations. Notification list/read/push UI is
later #194/#201 work and is not a storage blocker. Notice persistence is not proof
of browser delivery and grants no access or frozen voting authority.

## SQL proposal requiring schema/rollout review

- Add immutable nullable `publication_format` and `publication_fence` (UUID)
  to journal rows. The new trigger writes format 1/a fresh construction fence only for
  a new DRAFT -> PUBLISHED record. Existing journal rows retain NULL: a known old
  transition time does not establish that its notice fanout was completed.
- A matching transaction-local fence setting limits linked notice insertion to
  that publication's construction transaction; normal later transactions cannot
  extend its original audience. The fence resets on commit/rollback and is not
  a public token, DTO or authentication grant. A DB owner can forge GUCs; that
  threat is explicitly not solved. Persisted database transaction numbers were
  rejected here because logical restore can change their number space.
- Add nullable `publication_transition_id` and `publication_motion_id` to notices,
  with a composite same-motion FK and transition/recipient uniqueness. Only the
  correct publication transition and eligible organisation membership may be
  linked. Each new linked row must have exact journal time and the canonical
  motion-pointer payload, even after deferred checks are forced early.
- Linked notice identity/content is retained immutable; only `readAt` can change.
  Legacy unlinked notices are not relinked, rewritten or deleted by this SQL.
- Linked tenure id/account/organisation/unit associations cannot be reassigned;
  notice insertion takes membership SHARE locks so a concurrent identity UPDATE
  cannot transfer the recipient. Ending a tenure and changing its role remain
  permitted, including existing D11 membership ending.
- A deferred journal constraint validates evidence/window and exact notice audience
  at commit, including valid empty-audience publication. New motion INSERTs must
  start DRAFT; new departures from DRAFT use publication. No production legacy flag.
- I3 protects published/terminal legacy content as stored, and protects recorded
  publication through later lifecycle states. Cancellation/updatedAt and existing
  delivery/status operations remain separate permitted mutations. Returning to
  DRAFT/IN_PROGRESS/NULL or republishing an advanced lifecycle is not permitted.

This prototype does not turn the actor GUC into authentication, protect against a
database owner disabling triggers/forging arbitrary SQL, or implement #181 runtime
grants. The current actor helper explicitly is not an authorisation boundary.
Fence/format fields and retained immutable notice semantics are new schema proposals, not silently
accepted requirements. Before promotion: review the fields/constraints/retention,
add their Prisma representation and production migration with bounded upgrade/
rollback acceptance, adapt existing post-publication fixture setup without guard
bypasses, and run normal/full-stack migration and consumer acceptance.

## Replay / legacy

An authorised repeat while PUBLISHED and with one format-1 transition returns the
same metadata and does not consult a new clock, recompute recipients, update dates
or insert notices. This works after opening becomes due and with an empty audience.
Every repeat reauthorises the current actor.

OPEN/sealing/terminal states return 409; read metadata after ambiguous delivery,
never recreate or republish. Legacy PUBLISHED without a transition returns 409.
Legacy journal-only PUBLISHED also returns 409: its timestamp remains readable,
but its fanout completeness is unknown, so the candidate neither invents success
nor regenerates notices. This is an explicit migration refinement for review.
Existing legacy PUBLISHED records still freeze under the unchanged roster function;
the opening gate does not acquire a new publication-evidence requirement.

#224 remains deferred beyond evaluation. D11 membership ending and already-frozen
roots/proofs are unchanged. #219 enhanced login is parallel; synthetic accounts and
existing authentication are used here. Shared RFC edits remain separate from this
Core implementation candidate.

## Author-side schema assessment

`motion-publication-schema-review.md` records the completion-evidence, tenure
identity, retention and legacy-replay assessment. Four old-SQL defects were
reproduced before fixes; six regressions now cover NULL status, recipient transfer
(including concurrent construction), early deferred checks, canonical notice
time/payload and legacy notice relabelling. This is not independent approval.

Retained notices/read state and tenure links remain potentially personal data.
The current immutable-notice prototype has **no retention/purge implementation**;
it must not become an implicit indefinite real-user policy. Owner decisions and
implemented controls under #204 remain a real-user gate, separate from the later
notification UI. The review note lists exact schema/retention/consumer decisions
and production migration/fixture promotion requirements.

## Verification — 21 October

Full-schema fixture preparation now has a separate
`pnpm test:db:publication` probe. See `motion-publication-compatibility.md`: baseline
72 failures reduced first to 8, then to 2; explicit strict candidate-schema
expectations now give **210/210 pass**. This is a test profile, not schema approval.
Catalog fixtures now
join the four earlier runtime fixture suites moved
to real candidate-schema publication and database-drop cleanup without disabling
guards. Deployed-schema assertions remain strict; nested journal classification work remains;
do not promote the SQL or claim full-schema acceptance from the normal suite.
Normal commands pass 231 API/unit and 210 DB tests with the adapted fixtures,
both TypeScript checks, build, validation, 12 deployed migrations and no drift.

Schema-review follow-up: 231 API/unit and 207 DB tests pass, including all 28
isolated publication/upgrade/schema cases. Both TypeScript checks, all 12 deployed
migrations, build, Prisma validation and deployed-schema no-drift pass. The four
initial schema regressions failed on old SQL with missing expected rejections;
the fixed SQL passes them, the concurrent identity case and all real D11 races.
Only docs and test-only SQL/tests changed since the prior head; runtime remains
absent and ordinary regressions still run against the deployed schema.

The follow-up adds isolated upgrade acceptance against the current deployed
schema: a late injected DDL failure must restore the original schema, journal
function and legacy values; real table contention must fail within the SQL lock
budget without partial changes and allow retry; temporary contention must clear
and leave legacy data unchanged except for additive NULL fields. These tests use
the proposed SQL only, not a production Prisma migration. They do not establish
rollback after a successful deployment or full fixture compatibility under the
new guards.

Fresh reconciled-tree verification on main `fdd8c4a`: 231 API/unit and 201 DB
tests pass, including all 22 isolated publication/upgrade cases. Both TypeScript
checks, all 12 deployed migrations, build, Prisma validation and deployed-schema
no-drift pass. The separate #159 reconciliation at `16758af` passes 231 API/unit
and 179 DB tests with the same type/build/migration checks. No frontend suite or
browser/live-stack acceptance was rerun for this reconciliation.

Initial candidate evidence: 231 API/unit and 198 database tests pass, including 19 isolated
publication cases; both TypeScript checks, build, Prisma validation and unchanged
deployed-schema drift check pass. Each publication case applies all 12 deployed
migrations and then the test-only SQL in a fresh disposable database. The ordinary
179 DB regressions run against the deployed schema, not the proposed schema: this
does **not** claim full-suite compatibility with production publication guards.

The 19 cases cover real HTTP/auth and common metadata, strict body/default absence,
concurrent and empty-audience replay, tenant preference/co-owner/multi-unit rules,
SQL-precision minimum, actual-trigger opening boundary, journal/notice failure
rollback, deferred completeness and immutability, legacy data preservation and
freeze compatibility, membership time edges, authority revocation/timeouts,
future starts crossing waits, real D11 and PATCH races in both orders, supported
membership assignment in both orders, queued roster freeze, due-time replay, and
same-connection construction-fence reset after commit/rollback.

Disposable-image negative controls removing the deferred completeness trigger or
the I3 content trigger each fail their targeted regression with a missing expected
rejection; the unchanged candidate passes. No browser/BFF/WAF, live VMS, production
migration, notification UI/push or runtime activation acceptance is claimed.
## Current preparation follow-up — 21 October

The stack is reconciled with main `1561650` via #159 `33fc1d7`. Current normal
verification is 231 API/unit + 211 DB tests; the candidate-root suite is 211/211,
no skips. Types/build/12 deployed migrations/validation/no-drift pass. These are
mixed historical/current-schema counts, not 211 uniformly upgraded databases.
See [journal coverage and cleanup classification](motion-publication-journal-audit.md)
and the opt-in [synthetic fanout/lock-budget probe](motion-publication-scale-probe.md).
The SQL remains test-only; local measurements do not settle schema-owner decisions,
production migration, frontend acceptance or retention. The owner-agreed operating
envelope/profiling deferral is recorded in the scale note, not schema acceptance.
The concrete [frontend handoff](motion-frontend-handoff.md) asks for contract
acceptance or named incompatibilities plus adapter/test ownership and F1–F11
consumer evidence; Core tests are not frontend acceptance.
