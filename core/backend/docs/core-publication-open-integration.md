# Local publication / scheduled OPEN integration

23 October 2026. Local branch `prep/core-publication-open-integration` composes:

- main `2dcc204`;
- publication migration preparation `e2c3682` (including #159 `33fc1d7`, #233
  `176bab0` and overlapping-tenure regression `5d42251`);
- #210 confirmation/cancellation candidate `b4c2eed`.

This is a **local inactive integration**, not an approval or deployment of either
candidate. No public route, scheduler, sender, signer or feature flag is registered.
No remote PR is merged/pushed by this work. Existing auth and synthetic accounts
remain unchanged. The standalone migration verification record remains in
[publication migration preparation](motion-publication-migration.md).

## Integration decisions

The roster merge retains the accepted single membership-eligibility definition,
not #210's older duplicate SQL. Scheduled preparation passes its actual post-motion-
lock DB sample, `frozenAt`, to the rule; the explicit freeze API retains its supplied
sample. Passing optional `input.frozenAt` would pass NULL/undefined for scheduling
and silently lose time-bounded memberships. New cases use non-NULL membership start
times so all-NULL bounds cannot mask this integration error. Roster unit/account
pairs remain distinct while notices retain every eligible tenure.

The two migration artifacts are unchanged: confirmation/operator cancel is
`20261022160000`, publication is `20261023100000`. The combined Prisma schema and
exact schema-contract assertions include both. The existing static-artifact and
installed-publication-function parity checks remain active.

Supported fixture preparation uses real DRAFT-to-PUBLISHED publication and fanout.
Genuine historical scheduler/confirmation scenarios are seeded **before** the
publication migration, then assertions run with both schemas installed. Published
schedules are never edited to accelerate a test. Deadline/lock-wait cases cross
the real DB clock, including the E3 sample-before-close/commit-after-close case.
The #210 deadline guard's exact error is asserted separately from the overlapping
publication content guard, so one guard does not silently mask loss of the other.

Historical journal and confirmation-migration probes deliberately keep their
named old schemas until their explicit upgrade point. Historical setup uses SQL
where today's generated selectors would reference not-yet-existing columns. No
trigger disabling, replica-role switch, synthetic legacy flag or history deletion
is used to make the combined runtime tests pass.

## Composition coverage

`publication-open-integration.test.ts` covers:

1. OWNER and TENANT publication, early scheduled refusal, real due-time scheduler
   preparation, one frozen authorization from overlapping tenures, and a simulated
   VMS success through the real OPEN delivery service/repository.
2. Separate publication journal/freeze/first-confirmation samples; authorized
   publisher attribution remains on publication, worker OPEN attribution is NULL,
   and the exact original notice payloads, IDs and timestamps remain unchanged.
   These composition cases use repositories, not HTTP login; existing HTTP/auth
   reference cases remain separate coverage, not actual BFF acceptance.
3. A supported membership end after publication changes the later opening roster
   but does not regenerate publication notices or reinterpret their audience.
4. Durable admin CANCEL intent arriving during OPEN I/O retains the timely anchor
   receipt/confirmation without promoting Core to OPEN. CANCEL stays pending;
   no SEAL, result or remote-cancellation completion is invented. This internal
   transaction test is not acceptance of a public admin-cancel API.

`publication-confirmation-migration.test.ts` installs actual versioned SQL on
populated databases in both orders:

- Publication first: real canonical publication/notice evidence survives adding
  confirmation. An old stored OPEN receipt remains unclassified; replay is blocked
  as `unknown_open_confirmation`, never backdated from other history.
- Confirmation first: genuine accepted timely confirmation/receipt survives adding
  publication; historical publication completion remains NULL with no invented
  fanout, actor or timestamp.

These order cases test SQL/schema/data composition, not permission to deploy
backdated migrations or manipulate Prisma's migration ledger. Normal clean
Prisma bootstrap applies all 14 in chronological order. Coordinate release order
and inspect migration state with the owners before any existing deployment upgrade.
The initial old-receipt test seed attempted snapshot insertion outside the required
snapshot/command transaction and was correctly refused; the seed was corrected to
one transaction without changing a production guard.

## Verification

Initial focused checks passed 40 eligibility/confirmation/scheduler/schema cases,
then the four new publication-to-OPEN cases. The two populated order cases pass
after the fixture correction above. Two independent disposable-copy controls fail
at their intended assertions:

- Substitute optional `input.frozenAt` for the scheduled DB sample: both new
  OWNER/TENANT compositions fail instead of silently dropping temporal members.
- Remove the durable CANCEL-command promotion fence: the cancellation-intent case
  fails when a receipt incorrectly promotes the motion.

Final combined-tree verification passed:

- `pnpm typecheck`: generated client, static migration parity, source/test types.
- `pnpm test`: 241 API/unit tests, no failures or skips.
- `pnpm test:db`: 255 database tests, no failures or skips.
- `pnpm test:db:publication`: 255 isolated-root database tests, no failures or skips.
- `pnpm build`, `pnpm prisma:validate`, `pnpm prisma:check-migration`: pass;
  no schema drift. Historical-schema probes retain their explicit baselines;
  these totals do not mean every fixture starts with all 14 migrations.
- Fresh Prisma bootstrap: all 14 migrations applied in chronological order.
- Additional disposable Prisma publication-first probe: deployed the 13-migration
  publication branch, seeded one real canonical publication and notice, restored
  the confirmation artifact, then ran `prisma migrate deploy`. All 14 successful
  ledger entries were present, exact full journal/notice JSON rows were preserved,
  and the final schema had no drift. No ledger repair was needed in this fixture;
  this is not deployment-host acceptance or rollout authorization.

All checks use isolated Node 24.18.0/PostgreSQL 18.6 synthetic fixtures. Prisma
emitted a libssl-detection warning in the slim runner; all listed checks completed.
Hosted CI/smoke remains disabled due to exhausted credits. No browser, actual
VMS/chain, deployment-host or real-user acceptance is implied.

## Remaining gates and next slice

- #210 still needs independent Core implementation approval; retained VMS boundary
  acceptance is not that approval. The later migration/integration head also needs
  owner review. Neither PR's remote head is changed by local composition.
- Actual draft/edit/publish BFF mapping/screens and consumer flow evidence remain
  outstanding despite #159/#169 boundary acceptance.
- #191's tested local HTTP/action client is not included here, and no production
  ballot authorizer exists. The next Core slice must compose explicit frozen-unit
  authority and active-account checks with confirmed OPEN, timely accepted evidence,
  immutable deadline and all stop/closing evidence; status alone is insufficient.
- #214 lifecycle/unknown-outcome reads, SEAL/tally validation, guarded remote CANCEL
  sending and cross-service/browser acceptance remain activation prerequisites.
- Retention/restore/privacy under #204, #181 role/grant acceptance and deployment-
  host rehearsal remain separate. Test accounts only; no new purge policy or #224
  electorate change. Hosted smoke stays disabled; enhanced login remains parallel.
