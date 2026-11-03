# Publication migration preparation — #233 / #168

The later local [publication/OPEN integration](core-publication-open-integration.md)
composes this preparation with #210. Counts below remain the standalone `e2c3682`
record; see that integration note for combined-tree results and remaining gates.

23 October 2026. Based on #233 `176bab0`, #159 `33fc1d7`, and main
`2dcc204`. This local preparation adds a production Prisma representation and
versioned migration. It does **not** deploy them, register any route, enable a
worker/signer, approve real-user retention, or complete frontend acceptance.
Once merged and deployed, the normal migration runner would apply these guards
even while routes remain inactive; exact-head schema review is a real rollout gate.

## Accepted boundary and implementation

[Mikhail accepted the four schema points](https://github.com/mike-k-git/agora/pull/233#pullrequestreview-5600696777)
and [accepted the shared-eligibility extraction](https://github.com/mike-k-git/agora/pull/233#pullrequestreview-5613935853)
before this preparation. The latter review requested the overlapping-active-tenure
case, now covered for both vote types: notice IDs retain both eligible membership
rows while the real roster freeze keeps each unit/account pair once. A disposable
control removing roster `DISTINCT` fails both matrices at the uniqueness guard.

The new migration is `20261023100000_add_motion_publication`. It installs the
reviewed nullable format/fence and same-motion notice links, partial indexes,
tenure identity guard, immediate per-notice validation, deferred exact audience
check, published-content immutability and existing journal-function replacement.
Prisma represents the four columns and composite FK/unique identity. Partial
indexes, checks and trigger semantics are verified explicitly in DB tests.
The internal `publication_candidate` namespace is retained for compatibility;
its name is not a runtime feature flag or a second eligibility source.

`prisma/templates/motion-publication.sql` contains the non-policy DDL and one
marker. `prisma/publication-migration.ts` renders only fixed internal identifiers
from `eligibleMotionMemberships`; the checked-in migration is ordinary static SQL.
There is no runtime template load or migration-time TypeScript execution.

`pnpm prisma:check-publication` (also part of typecheck) requires byte-for-byte
agreement between the template/shared rule and versioned artifact. Tests install
the **artifact**, not freshly rendered replacement SQL. A root-DB check compares
the Prisma-deployed function's stored body with the rendered definition, and the
eligibility matrices compare publication notices, explicit expected identities
and real freeze output. A future policy change requires a new reviewed migration;
never rewrite an already-applied artifact to make a parity check green.
The tooling's `--write` mode is only for preparing an unapplied artifact, not part
of application startup, migration deployment, build or verification.

## Compatibility and rollout plan — not execution authorization

1. Obtain exact-head owner review of the migration/Prisma representation. Coordinate
   the final branch with #159/#210 and any intervening migration changes. This tree
   at `e2c3682` did not include #210's confirmation schema or claim combined
   acceptance. The later local integration is documented separately above.
2. Use synthetic data only. Keep application routes and workers inactive. Inventory
   actual writers and stop writes for the migration window: new status-only
   DRAFT-to-PUBLISHED writes intentionally fail without attributed complete fanout;
   new non-DRAFT motion inserts are also refused. No mixed-writer compatibility is
   promised for arbitrary SQL or a different publication implementation.
3. Take an operator-controlled checkpoint and rehearse on the deployment host.
   Run the unchanged migration via Prisma with the configured migration identity.
   Separate least-privilege role/grant acceptance remains #181 work, including
   schema USAGE/function execution for `publication_candidate`; these tests use
   the current owner role and do not prove a future restricted-role deployment.
   The SQL uses
   a transaction, a 3-second lock budget, 4-second statement budget and 60-second
   overall transaction budget on PostgreSQL 18. It takes exclusive locks on motions,
   journal, notifications and memberships. Index/constraint work must fit those
   budgets; do not silently increase them when rehearsal fails.
4. On any failure, verify rollback and inspect Prisma migration status. Resolve a
   failed migration record only after confirming the schema/data match the baseline,
   then retry deliberately after resolving contention/capacity. SQL rollback tests
   are not acceptance of automatically repairing Prisma's migration ledger.
   Eduardo's independent #251 deployment rehearsal at `e2c3682` established that
   Compose removes the old Core backend before running `core-migrate`. On failure,
   **Core stays down**: the replacement backend does not start, and another `up`
   stops at Prisma `P3009` until the failed ledger entry is explicitly resolved.
   Because the migration has its own `BEGIN`, Prisma can report only "current
   transaction is aborted" and leave `_prisma_migrations.logs` empty; an empty
   logs column does not mean there was no underlying failure. Privately inspect
   `docker compose logs core-db` using the same Compose files/project/environment
   as the failed deployment; the original PostgreSQL cause is in that server log.
   Do not copy raw logs, SQL or credentials into routine reports.
   After verifying exact rollback and resolving the cause, run the operator's
   configured equivalent of `docker compose run --rm core-migrate pnpm prisma
   migrate resolve --rolled-back 20261023100000_add_motion_publication`, then
   explicitly repeat the reviewed `up`/deployment and verify backend health.
   Do not mark a partial migration applied, edit checksums/applied SQL, or remove
   `BEGIN`/`COMMIT` merely to improve error output. This note records Eduardo's
    Linux/WSL2 evidence, not a new deployment-host or macOS rehearsal.
   The composed #252 confirmation migration,
   `20261022160000_open_confirmation_and_operator_cancel`, has the same failure
   reporting/recovery boundary. Eduardo rehearsed it at `55bd266` with a held
   `delivery_attempts` lock: the original `OPEN confirmation migration lock timeout`
   is in the private `core-db` server log; Prisma's "current transaction is aborted"
   is the follow-on error and can leave its ledger logs empty. Verify exact rollback,
   release/fix the cause, then use the matching configured migration identity and
   Compose files/project/environment to run `docker compose run --rm core-migrate
   pnpm prisma migrate resolve --rolled-back
   20261022160000_open_confirmation_and_operator_cancel`. Deliberately rerun the
   reviewed deployment and verify all migrations, no drift and backend health.
   A plain rerun before ledger resolution stops at `P3009`; Core stays down.
   Resolve only the migration that actually failed, never mark it applied to bypass
   the guard. This records his independent Linux/WSL2 rehearsal, not a new failure
   rehearsal or authorization to deploy/reset the normal stack.
5. Verify all migrations applied, exact schema/guards, installed-function parity,
   no drift, D11 and supported publication/replay/freeze behavior. Existing legacy
   rows keep their content/history and NULL completion links: no fabricated actor,
   timestamp or fanout. Legacy PUBLISHED rows still freeze without new evidence;
   journal-only/unknown-fanout publication replay stays 409.
6. Only after separate consumer/composition acceptance may a later task register
   routes. Nothing here enables voting or substitutes publication notices for the
   opening roster. Notification list/read/push remains #194/#201 work.

Failure rollback is transactional and tested. **Rollback after successful deployment
is not an automatic down migration.** Do not remove evidence, columns or guards to
downgrade a populated database. Keep routes disabled and use an owner-reviewed
forward repair, or a validated synthetic-only restore. Real-data restore/purge
controls remain separate gates; no erasure replay/quarantine policy is invented.

## Retention, consumer and scale limits

The retained-notice/tenure guards do not authorize indefinite real-user retention.
Eduardo's #204 notice/read-state lifetime and D11-clearing proposal remains a
proposal; no purge, restore exception or privacy-policy change is implemented.
Actual D11 still ends retained tenures without deleting linked publication evidence.

Frontend accepted the #159/#169 request/metadata/replay/error and per-membership
notice boundaries. Actual BFF mapping, screens and F1–F11 evidence remain outstanding;
Core's reference-consumer tests do not supply them. Preserve existing auth and
synthetic accounts; no enhanced-login/OAuth dependency is added.

Keep the accepted operating envelope: at most 500 units, 3,000 candidate users
including ended tenures, one publication at a time. No cap, queue, longer budget
or profiling project is introduced. Deployment-host capacity remains unverified;
the populated-upgrade fixture is historical migration coverage, not a larger
supported fanout envelope.

## Verification record

Node 24.18.0 / pnpm 10.14.0 / PostgreSQL 18.6, isolated arm64 Linux containers,
database and runner dependencies/build output on disposable tmpfs:

- `pnpm typecheck`: source, test and migration tooling TypeScript checks plus
  static-artifact parity pass.
- `pnpm test`: **232/232** API/unit tests; no skips.
- `pnpm test:db`: **222/222** DB tests; no skips, including 43 focused
  eligibility/publication/schema cases and all D11/lock/journal/recovery regressions.
- `pnpm test:db:publication`: a second isolated-root **222/222** DB run, no skips.
  Both totals retain explicitly historical migration cases, not 222 uniformly
  new-schema databases. Runtime fixtures install the static production artifact.
- Prisma migration deployment passes both the existing-12-to-13 upgrade and a
  fresh 13-migration bootstrap. Fresh bootstrap also passes 13 focused installed
  function/schema cases and no-drift. Populated-upgrade coverage preserves 1,000
  synthetic legacy motions/journal rows and 1,000 notices without backfill.
- Late DDL failure, three-second lock timeout and four-second late-statement
  timeout preserve the exact baseline schema/data and permit an explicit clean
  retry. A successful-install destructive down migration and 60-second expiry
  itself were not tested or authorized.
- Five disposable-copy controls fail at the intended regression: missing roster
  `DISTINCT`, static policy drift, installed-function drift, missing partial index
  and missing deferred completeness guard. No tracked source was mutated.
- Build, Prisma validation and schema/database no-drift pass. Final whitespace,
  relative-link, writable-path and inactive-registration checks pass.
- Exact-envelope probe: 500 units / 3,000 candidates, three publications plus
  exact replays; publication 0.820–0.922s, replay 0.542–0.584s. Independent 10-unit,
  61-candidate late-user contention times out at 3.065s with exact rollback and
  explicit retry. This is not full-envelope contention, host capacity or SLA.

Prisma emitted libssl-detection warnings in the slim runner; generation/migration
and validation commands nevertheless passed. No hosted smoke, live VMS, BFF/browser,
deployment-host or #210-combined-tree acceptance is claimed. Hosted smoke stays
disabled; broader profiling remains deferred to the agreed trigger.

Historical counts in the other preparation notes remain evidence for their named
earlier heads, not current migration or deployed acceptance.
