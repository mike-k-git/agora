# Inactive durable close enqueue — #192

25 October 2026. Core-only slice based on corrected inactive #253 `9cc989e`,
including publication/confirmation integration #252 `55bd266` and #210 `b4c2eed`.
Independent prerequisite implementation reviews remain outstanding. This does not
change those published heads or compose #262/#263 transport/classifier code.

Accepted lifecycle direction is on [#192](https://github.com/mike-k-git/agora/issues/192#issuecomment-6265657573),
with native confirmation clock/E3 and cancellation qualifications retained on
#210 and approved, unmerged #223. The obsolete parked-SEAL/late-first-OPEN-to-result
proposal is not implemented. No shared RFC, schema, migration or provider change.

## Repository boundary

`createScheduledCloseRepository` supplies internal `listDueCloseCandidates` and
`prepareScheduledClose`. No public DTO/API/status mapping, worker, timer, route,
environment, signer, HTTP call, SEAL receipt/result storage or notification writer.
Normal composition does not import it. Existing auth and synthetic accounts remain
unchanged. Existing `motion_commands` types/unique key and lifecycle journal suffice
for enqueue; the OPEN-only receipt constraint stays untouched.

Discovery validates limit 1–100 and optional UUID cursor, scans due OPEN rows in
UUID order and performs no mutations. It deliberately does not turn visibility
into admission or hide inconsistent due OPEN records. The caller must advance
past refused/operator records and restart each subsequent pass; this is not a
durable operational-error discovery/monitoring implementation. Neither results
nor cursor grant authority; concurrent changes can alter the set.

Preparation configures existing bounded transaction-local timeouts before taking
the motion lock, then locks existing commands in UUID order. One materialized
native DB-clock sample **after every wait** establishes due (`now >= closesAt`)
and evidence consistency, preserving microsecond precision. No JS/discovery/
transaction-start time decides eligibility. All supported cancellation/closing
writers must acquire the motion lock before inserting intent; absent rows are not
serialized by an FK lock. No user lifecycle lock is needed to close retained frozen
governance data, and no DB lock spans network I/O.

The ordinary path requires OPEN, a valid immutable deadline/opening window, matching
frozen snapshot and delivered OPEN receipt, true first-confirmation classification
and native first-confirmation time at/after freeze, not in the future and strictly
before close. Equality for **first confirmation** is late. Acceptance before close
followed by post-close commit remains normal closing (E3). No bare status/hash/flag
replaces the other evidence; requeued OPEN fails closed.

Any cancellation metadata (including partial legacy fields), operator cancellation
intent or CANCEL command blocks competing enqueue. A SEAL plus cancellation evidence
is operator work. This does not authorize a CANCEL or settle older OPEN senders:
their attempts/receipts remain unchanged. Exact OPEN replay cannot reopen a provider
that is sealing/sealed under the already accepted provider contract; normal closing
does not invent a new quiescence guarantee for later remote cancellation.

One transaction inserts one pending SEAL command and journals `OPEN -> SEAL_IN_PROGRESS`
with explicit NULL worker actor. Both roll back on insert/journal/lock failure.
No OPEN receipt is copied as a SEAL receipt; no publication notice/frozen right,
schedule, ballot, result or prior history is changed.

Consistent finalizing/operator-blocked state with an existing SEAL returns its ID
without resetting status, attempts, lease, retry schedule or error. `existing` is
not operator recovery, dispatch permission or proof of remote delivery. OPEN with
SEAL, or finalizing state without SEAL, is not repaired. Terminal/non-open targets
and not-yet-due targets receive no new work. Missing/conflicting opening evidence
produces a closed internal operator code. Late/unknown PUBLISHED never gets a parked
SEAL, fabricated OPEN, cancellation or result. The current outbox claimant still
selects **OPEN only**; this module does not enable SEAL claiming/delivery.

## Acceptance / verification boundaries

Real PostgreSQL fixtures use actual roster preparation, claim/dispatch and OPEN
completion. Short-window legacy motions are seeded **before** the publication
migration, then run under all current guards. No published deadline mutation,
trigger disabling or production guard removal accelerates a test. Deliberately
inconsistent imported-confirmation rows are labelled, not claimed as valid writes.
Extra disposable test triggers only inject a commit delay or persistence failure;
they do not weaken existing guards. Complete native JSON snapshots compare retained
opening/attempt/roster/governance evidence.

Focused cases cover concurrent closers, both motion/command lock waits crossing
close, deadline refusal before scheduler progress, E3, late/equality/unknown/invalid
confirmation, cancellation writer ordering, rollback, command identity re-entry,
blocked SEAL retention, inconsistent/terminal states, keyset progress and current
OPEN-worker exclusion. Exact physical DB-clock equality at close is not a
deterministic runtime seam: an explicit source-level regression asserts inclusive
native cutoff, while real DB waits exercise before/after and native confirmation
equality. Do not describe the source check as a real-clock equality execution.

## Focused execution evidence

Node 24.18.0 / pnpm 10.14.0 / PostgreSQL 18.6, disposable tools-image runner:

- **23/23 focused** (21 DB + 2 API/source-contract) pass, no skips/failures.
  Source/test types and static publication migration parity pass.
- Eight independent disposable-container controls fail at intended assertions:
  removed cancellation fence, removed confirmation proof, lost native timeliness,
  transaction-start instead of post-wait clock, missing lifecycle transition,
  SEAL accidentally claimable by OPEN worker, changed re-entry command identity,
  and exclusive instead of inclusive close cutoff. The final control is explicitly
  a source-contract assertion, not exact physical-clock equality execution.
- Initial fixture errors were correctly rejected: imported delivered commands
  retained non-NULL active leases; an OPEN fixture attempted a forbidden return
  to PUBLISHED. Fixtures were corrected to satisfy terminal lease metadata and
  test genuine PUBLISHED separately; no production/schema guard was changed.

## Full verification

- Fresh Prisma bootstrap applied all **14** existing migrations. No migration was
  added, rewritten or repaired.
- **291/291 API/unit**, **302/302 normal DB** and **302/302 isolated-publication-root
  DB** tests pass, no failures/skips. Named historical migration probes retain
  their explicit old baselines; these totals do not mean every nested fixture
  began with all 14 installed.
- Source/test types including static publication artifact parity, build, Prisma
  validation and schema/database no-drift check pass.
- Full-run implementation/API/DB tests match retained source byte-for-byte;
  negative-control mutations were restored in disposable containers only.
  Dependencies, generated/build/control artifacts are outside source worktrees.
- No live VMS/chain, BFF/browser, restricted-runtime-role, deployment-host or hosted-CI
  checks ran. No actual scheduler/SEAL delivery was activated. Local PostgreSQL
  acceptance is not cross-service or real-user acceptance.

Independent Core review,
future sender eligibility/leases, guarded CANCEL, agreed immutable SEAL evidence,
fenced reconciliation/tally/result finalization, BFF/privacy/browser and deployment
acceptance remain gates. No public admin-cancel API is implemented by test-only
writer-protocol coverage. #192's receipt-storage choice remains a design request.
No real users, push, merge, deployment or activation are authorized; hosted smoke
remains disabled.
