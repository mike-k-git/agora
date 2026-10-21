# Publication full-schema compatibility work — #233

This is test preparation, not schema-owner approval or production migration
promotion. Baseline reviewed: `efa4f9d`, main `fdd8c4a`. No production source,
Prisma schema/migration, frontend or runtime composition is changed here.

## Reproducible full-suite probe

With an isolated PostgreSQL test service and `TEST_DATABASE_URL` ending `_test`:

```sh
pnpm test:db:publication
```

The runner creates a uniquely named disposable database, applies all deployed
migrations plus `tests/fixtures/motion-publication-candidate.sql`, runs every
existing `tests/database/*.test.ts` file with that database URL, propagates the
test process's exit status, checks for disabled guards and drops its own database.
It does not run Prisma migration deployment against a supplied persistent database.
The runner needs CREATE/DROP DATABASE privileges, like the existing isolated
publication/journal tests. It must only use disposable test infrastructure.

Important: some tests create their own old-version databases/schemas to test
historical migrations. The root candidate database does not automatically upgrade
those nested databases. Passing journal tests on their old schema is not evidence
of runtime journal compatibility with publication guards. Those paths must be
classified and runtime journal cases adapted separately before claiming complete
new-schema acceptance. Exact deployed-schema assertions also remain meaningful;
do not silently accept arbitrary extra columns/FKs to make a probe green.

## Verification for this fixture slice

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

After this slice, the full probe completes with **200 pass / 8 fail / 208 total**,
no skips. All four adapted suites pass against candidate-schema fixtures (including
their real lock races and worker/recovery code). The added historical malformed-
policy test accounts for the extra test. Remaining failures are exactly the six
catalog cases and two strict deployed-schema expectations above. The runner returns
nonzero; it deliberately does not filter these failures out. This is measurable
partial progress, **not full-schema acceptance**.

1. Adapt the six catalog cases and their cleanup. Use actual publication for new
   motions/races. Seed due/unknown legacy publication and unsupported IN_PROGRESS
   fixtures before upgrade; preserve nullable `publishedAt` and privacy assertions.
2. Keep the deployed-schema contract strict and add an explicitly reviewed candidate
   schema expectation for its four additive columns, composite FK and indexes.
   This must not imply the schema was accepted by its owners or change Prisma yet.
3. Separate historical journal migration tests from runtime journal/completion tests.
   Upgrade the latter fixtures, preserving original timing/actor/rollback assertions
   while accounting for genuine publication history instead of deleting it.
4. Audit remaining fixture cleanup and nested databases, then run the entire
   compatibility suite without guard-disabling setup/cleanup. A green normal suite
   alone is not sufficient. Production migration/drift representation, scale/lock
   budgets and schema/retention/consumer approval remain later gates.

No route, worker, signer, retention purge, frontend acceptance or merge is enabled.
