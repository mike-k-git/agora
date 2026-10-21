# Publication full-schema compatibility work — #233

This is test preparation, not schema-owner approval or production migration
promotion. Baseline reviewed: `efa4f9d`, main `fdd8c4a`. No production source,
Prisma schema/migration, frontend or runtime composition is changed here.

Current status supersedes that original baseline: Mikhail's four schema points
were conditionally accepted at 13:44 on 21 October, with shared eligibility as
the pre-migration prerequisite (see `motion-publication-schema-review.md`). The
shared-rule follow-up refactors inactive roster source as well as test SQL;
Prisma/migrations/normal composition remain unchanged. Historical evidence below
must not be read as a continuing blanket absence of schema-owner response.

## Reproducible full-suite probe

With an isolated PostgreSQL test service and `TEST_DATABASE_URL` ending `_test`:

```sh
pnpm test:db:publication
```

The runner creates a uniquely named disposable database, applies all deployed
migrations plus `tests/fixtures/motion-publication-candidate.sql` rendered through
`tests/helpers/publication-sql.ts` from the shared eligibility definition, runs every
existing `tests/database/*.test.ts` file with that database URL, propagates the
test process's exit status, checks for disabled guards and drops its own database.
It does not run Prisma migration deployment against a supplied persistent database.
The runner needs CREATE/DROP DATABASE privileges, like the existing isolated
publication/journal tests. It must only use disposable test infrastructure.

The runner explicitly sets `CORE_TEST_SCHEMA_PROFILE=publication-candidate` for
its child tests. Only test code reads this setting; it selects an exact assertion
set, not application behavior or a guard bypass. Ordinary commands default to
`deployed`. Unknown profile values fail immediately. Schema shape is never used
to automatically relax expectations or infer which additions have been approved.

Important: some tests create their own old-version databases/schemas to test
historical migrations. The root candidate database does not automatically upgrade
those nested databases. Passing journal tests on their old schema is not evidence
of runtime journal compatibility with publication guards. Those paths must be
classified and runtime journal cases adapted separately before claiming complete
new-schema acceptance. Exact deployed-schema assertions also remain meaningful;
do not silently accept arbitrary extra columns/FKs to make a probe green.

## Initial fixture slice verification — `1d564a5`

- Normal commands: **231 API/unit and 208 DB tests pass**, no skips; both TypeScript
  checks, all 12 deployed migrations, build, Prisma validation and deployed-schema
  no-drift pass. This is now mixed-schema coverage: adapted runtime fixtures and
  publication cases use candidate databases; older catalog/journal/schema tests
  still use their original schema choices.
- Full candidate-root command: **200/208 pass, 8 fail**, no skips; nonzero exit
  status is retained. This is not an expected-green CI gate yet.
- No production source/SQL was changed to accommodate the fixtures. Candidate
  guards stay unchanged; the adapted four suites contain no trigger-disabling
  cleanup. No browser/BFF/WAF/live-VMS or production migration acceptance claimed.

## Initial findings

The unmodified full-suite probe completed with **135 pass / 72 fail / 207 total**:

| Area | Failing cases | Classification |
| --- | ---: | --- |
| Delivery recovery | 21 | Direct PUBLISHED inserts in ordinary fixture setup |
| OPEN delivery | 10 | Direct PUBLISHED inserts in ordinary fixture setup |
| Outbox/erasure fencing | 22 | Direct PUBLISHED inserts in ordinary fixture setup |
| Roster persistence | 11 | Direct PUBLISHED inserts; later corrupt-policy mutation |
| Catalog | 6 | Legacy/preparation-state setup and simulated publication without required evidence/fanout |
| Schema contract | 2 | Exact deployed columns/FKs intentionally do not include proposed additions |

This is a fixture/schema-acceptance inventory, not a claim all failures are harmless
or that no production incompatibility remains. The failures must be resolved or
explicitly assigned to historical upgrade tests, not hidden by test-name filters.

## Fixture adaptation in this slice

- OPEN delivery, recovery, runtime outbox fencing and roster persistence now use
  one disposable **candidate-schema** database per fixture. Other clients/pools
  resolve that exact fixture URL rather than accidentally connecting to the root
  deployed-schema database. Nested recovery pagination fixtures deliberately share
  the same database so their jobs appear in one page sequence.
- Ordinary published motions start as complete DRAFTs and use the real attributed
  publication repository, including its window validation and notice fanout.
  Original OPEN freeze/delivery/recovery assertions are retained.
- Cleanup drops the generated database. The four adapted suites no longer disable
  history/deletion triggers or delete protected rows. The helper checks trigger
  enablement before disposal. No production guard bypass or legacy flag is added.
- A recovery test previously reset verified OPEN back to PUBLISHED just to stage
  cancellation. It now tests cancellation intent before and after the first receipt
  with natural retained PUBLISHED/OPEN states, without a backwards lifecycle write.
- The old invalid-policy roster case is split: a new published motion refuses the
  corrupting write, while a separate genuine pre-upgrade invalid PUBLISHED fixture
  still refuses freeze after upgrade and retains its original unknown history.
  Historical data is seeded before candidate SQL exists, never by disabling guards.

## Remaining work before full-schema acceptance

After the initial slice, the full probe completes with **200 pass / 8 fail / 208 total**,
no skips. All four adapted suites pass against candidate-schema fixtures (including
their real lock races and worker/recovery code). The added historical malformed-
policy test accounts for the extra test. Remaining failures are exactly the six
catalog cases and two strict deployed-schema expectations above. The runner returns
nonzero; it deliberately does not filter these failures out. This is measurable
partial progress, **not full-schema acceptance**.

The catalog follow-up resolves its six cases. The schema-expectation follow-up
below addresses the two exact-shape failures without approving the proposal.

1. Separate historical journal migration tests from runtime journal/completion tests.
   Upgrade the latter fixtures, preserving original timing/actor/rollback assertions
   while accounting for genuine publication history instead of deleting it.
2. Audit remaining fixture cleanup and nested databases, then run the entire
   compatibility suite without guard-disabling setup/cleanup. A green normal suite
   alone is not sufficient. Production migration/drift representation, scale/lock
   budgets and schema/retention/consumer approval remain later gates.

## Catalog follow-up

All 24 catalog DB tests now run in their own upgraded disposable databases. Their
extra connection pools target those same fixture databases, and cleanup drops the
database with guards enabled rather than disabling journal/deletion triggers.

- Due legacy publication, old lifecycle/preparation matrices (including
  IN_PROGRESS), and publication with unknown time are seeded before upgrade.
  Reads and edits after upgrade preserve privacy, status/content and unknown
  publication evidence; no new backdated publication is fabricated.
- New pagination publication uses the actual publication repository. The test
  retains UUID paging/deleted-boundary behavior, canonical journal-derived time,
  nullable legacy `publishedAt`, and authorisation revocation at the next page.
  New real publications use future schedules relative to the wall clock so they
  do not expire on a fixed calendar date; historical and precision fixtures keep
  their deliberate fixed dates and the existing fixed auth/read clock.
- Both PATCH/publication race orders now call the real publication repository.
  Real lock waits establish who owns the motion first; publication commits one
  journal transition and notices. A queued edit cannot change published content;
  a queued publication sees the edit that committed first. No status-only mock
  transaction is used.

Focused verification: 24/24 catalog DB tests and both TypeScript checks pass.
The whole candidate-root probe now reports **206 pass / 2 fail / 208 total**, no
skips. The two remaining failures are exactly the unchanged deployed-schema
column/FK assertions; all six catalog failures are resolved. The command still
returns nonzero. Nested historical journal databases are still not automatically
upgraded, so this is not complete new-schema or production migration acceptance.
No runtime code, candidate SQL guard, schema expectation or test-name filter was
changed by this follow-up. Root-schema and nested journal coverage remain distinct.

## Explicit candidate-schema expectation follow-up

The deployed column/FK maps remain unchanged. Only an explicit candidate test
profile adds the four specified nullable, no-default columns and the same-motion
composite FK. Exact comparison still rejects additional/missing/wrongly typed
columns, keys, defaults, nullability and relationships in either profile. Names
of profile-sensitive tests say `deployed` or `publication-candidate`, not approved
candidate schema.

Two new tests inspect the four publication indexes (including the composite
unique-constraint index): exact table, key order, predicate, uniqueness, method,
readiness/validity and absence of extra INCLUDE attributes. They also check that
the same-motion FK is validated, immediate, MATCH SIMPLE and NO ACTION on update/
delete, and the composite unique constraint remains validated and immediate.
The deployed profile requires these candidate indexes/constraints to be absent.

The nine focused candidate schema tests pass. Six disposable negative controls
confirm refusal of a missing recipient index, nonunique replacement index, extra
column, changed FK delete action, candidate DB with deployed expectations, and an
unknown test profile. Controls mutate only their generated databases and drop
them afterward; no source guard or test-name filter is changed.

The whole candidate-root command now passes **210/210 DB tests**, no skips and
exit zero. The extra two tests inspect candidate index/constraint definitions in
candidate mode and their absence in deployed mode. Earlier 206/208 and 200/208
results above are dated progress evidence, not the current command outcome.
The normal commands separately pass **231 API/unit + 210 DB tests**, both TypeScript
checks, 12 deployed migrations, build, Prisma validation and deployed-schema
no-drift. Both commands still include historical tests with their intentionally
old databases; those counts are not 210 upgraded runtime databases.

This tests the proposal precisely, not owner agreement. Neither Prisma schema nor
production migration/guard SQL changes. A green candidate-root run still cannot
prove nested runtime journal databases are upgraded or cleanup bypasses removed;
the remaining audit above is required before complete new-schema acceptance.

No route, worker, signer, retention purge, frontend acceptance or merge is enabled.

## Journal coverage and cleanup audit follow-up

The [schema-specific journal and cleanup audit](motion-publication-journal-audit.md)
supersedes the unresolved runtime-journal/trigger-cleanup inventory above, without
reclassifying earlier test evidence. Of 28 journal tests, 18 now start on candidate
schemas, four seed historical rows before candidate upgrade, and two upgrade both
the historical journal and candidate before testing preserved exceptional data.
Four historical-only migration/parent-key regressions intentionally remain on old
schemas. A new candidate parent-key race checks its stronger identity boundary.

All ten account-erasure contract cases now use candidate disposable databases;
replicas close before database-drop cleanup. No DISABLE/ENABLE TRIGGER,
`session_replication_role`, TRUNCATE or DROP TABLE commands remain in the tests
tree. Remaining dropped triggers are synthetic test-only pause/failure guards.
The shared helper checks nine required journal/publication guards still exist and
are enabled, as well as checking for any disabled noninternal trigger.

Final verification: **211/211 candidate-root DB tests**, **231/231 API/unit** and
**211/211 normal DB tests**, no skips; both TypeScript checks, build, all 12
deployed migrations, Prisma validation and deployed-schema no-drift pass.
Focused journal/erasure verification passes **38/38**. These counts include the
explicit historical-only regressions, not 211 uniformly upgraded databases.

Production schema/migration, owner agreement, scale/lock budgets, consumer
acceptance and real-user retention controls remain outstanding. Runtime stays
inactive; this audit is not deployment or frontend/live-stack flow acceptance.

## Main reconciliation and scale preparation

Reconciled the stack with main `6df815c` (#234 development Server Action
argument-log suppression) through #159 `bd60a8f`. No conflicts or authored runtime
change. Fresh combined-tree verification passes 231 API/unit, 211 normal DB and
211 candidate-root DB tests, no skips, both TypeScript checks, build, all 12
deployed migrations, Prisma validation and deployed-schema no-drift. Historical
schema classifications from the journal audit are unchanged.

An opt-in [synthetic fanout/lock-budget probe](motion-publication-scale-probe.md)
now measures the unchanged repository/SQL under existing budgets and checks
audience identity, commit evidence, exact replay and rollback. It is not part of
the ordinary suite and does not choose a supported production audience size.
The earlier statement that scale evidence is absent remains true for deployment
acceptance; local measurements and their limitations are recorded separately.

### Reconciliation after merged #220/#221

Main `1561650` is reconciled through #159 `33fc1d7`; #233's merge point is
`6332c45`. No conflicts; inherited changes are product/RFC/privacy/terms documents,
not new Core runtime behavior. Fresh 231 API/unit + 211 normal DB + 211
candidate-root DB tests pass, no skips, with both TypeScript checks, build, 12
deployed migrations, validation and deployed-schema no-drift. #159 independently
passes 231 API/unit + 179 DB and the same tooling checks. Prior performance results
remain dated local evidence; the scale matrix was not rerun for these doc merges.

The [frontend handoff](motion-frontend-handoff.md) records exact request/DTO/page/
publish/replay/error and ambiguous-delivery questions with F1–F11 consumer cases.
It adds no API, test listener or normal runtime registration. Owner acceptance,
retained BFF tests and actual frontend-flow evidence remain distinct milestones.
## Reference-flow and exact-envelope follow-up — 21 October

Added five test-only real-login/reference-consumer cases and the opt-in exact
500-unit / 3,000-candidate fixture. No source route/schema/migration/composition
changes. The handoff note records partial F6/F8/F11 coverage and explicitly
distinguishes injected transport observations from frontend/browser acceptance.

Fresh Node 24.18.0 / PostgreSQL 18.6 checks: 231 API/unit, 216 normal DB and 216
candidate-root DB tests pass, no skips; both TypeScript checks, build, all 12
migrations, Prisma validation and deployed no-drift pass. Candidate-root still
includes the documented historical-only migration/journal regressions; it does
not mean 216 uniformly upgraded databases. The five added reference flows each
use the upgraded disposable helper and its required/enabled-guard disposal check.

Three exact-envelope publications and exact replays passed; details/limitations
are in `motion-publication-scale-probe.md`. The existing populated historical
upgrade/DDL rollback/lock timeout and retry cases were rerun, not replaced with
an empty-DB-only upgrade claim. No production promotion or deployment-host probe.

The first full-suite container invocation omitted Prisma generation and failed
module loading before most API tests. Corrected invocation starts with
`pnpm typecheck` (which generates the client); the complete fresh rerun above
passes. No source or test assertion was relaxed to address that setup error.
## Shared eligibility prerequisite — 21 October follow-up

`eligibleMotionMemberships` is the one membership-level SQL source. Freeze uses
bound values and distinct unit/account projection; all candidate SQL installers
render the same query into `recipients()` through the shared test-only loader.
No new production DB function dependency, Prisma/migration, lifecycle admission
or runtime registration. The four schema points are conditionally accepted;
this prerequisite implementation itself is submitted for owner re-review.

Three new DB cases characterise owner/tenant voting, multiple co-owners/tenants,
tenant fallback, empty/tenant-only/erased-owner units, ended/future tenures,
multi-unit accounts and native microsecond start/end equality. Real publication
notice IDs and real frozen roster pairs are checked against explicit expectations,
not just against each other. Erased synthetic users explicitly set anonymizedAt;
the initial matrix failed because NULL email alone is not that lifecycle signal.
The production predicate was not changed to accommodate that fixture error.

Two disposable-container mutations of the shared source prove the expectations
are not self-fulfilling: dropping the active-owner condition fails the tenant
matrix; reversing tenant preference fails that matrix and the precise boundary
case. No repository source was mutated for these controls.

Fresh final checks: **231 API/unit + 219 normal DB + 219 candidate-root DB**, no
skips; both types, build, 12 migrations, validation and deployed no-drift pass.
The historical-only journal/migration classifications remain as documented, not
219 uniformly upgraded DBs. Exact 500-unit / 3,000-candidate publication/replay
regression passes all three samples under unchanged budgets; independent 10-unit
late-user contention still rolls back exactly and permits explicit retry.

No browser/BFF/live-VMS, deployment-host or broader profiling claim. Conditional
schema acceptance is not migration/retention/consumer/activation acceptance. No
#224 electorate change or publication reading-delay requirement is introduced.
