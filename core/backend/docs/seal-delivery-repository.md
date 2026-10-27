# Inactive SEAL claim/dispatch/acknowledgement persistence — #192 / #265

This note records the #274 acknowledgement-only snapshot. The subsequent inactive
C02 increment adds failure/local-disposition persistence as described in
[`seal-delivery-dispositions.md`](seal-delivery-dispositions.md); historical
non-goals and verification totals below remain attributed to #274, not that increment.

Based on receipt migration #272 (`3002058`) and its canonical Core parents.
Core-only persistence increment, implementing part of the selected C01/C03
direction in [#265](https://github.com/mike-k-git/agora/pull/265). No wire contract,
applied migration, schema, existing OPEN claimant or provider change.

## Internal surface

`createSealDeliveryRepository(prisma, { retryGapSeconds, ... })` exposes:

- `listPendingCandidates(limit, after?)`: bounded UUID-ordered discovery; continue
  after each discovered command even if its later claim is refused. Restart the
  cursor on a later sweep. A discovery row is never dispatch authority.
- `tryClaim(target, leaseSeconds)`: one motion-first fenced claim. Busy motions
  are skipped; command/attempt waits use bounded lifecycle transaction timeouts.
  Recheck exact closing lifecycle, due close/delivery, canonical timely OPEN/frozen
  evidence, stop intent, receipt absence, native lease expiry, consistent native
  attempt history and dispatch-relative spacing. Atomically grant a native-time
  lease, increment generation and insert its durable claimed attempt.
- `beginDispatch(claim, minimumRemainingSeconds)`: re-lock motion → commands →
  current/supplied attempts. Recheck domain/history/spacing and the native strict
  `lease_expires_at > now + minimumRemainingSeconds` predicate after lock waits.
  Only the matching claimed attempt becomes dispatching; repeated permission fails.
- `recordAcknowledgement(claim, hash)`: accept only a trusted internal provider
  acknowledgement with canonical lowercase hexadecimal hash. This is not a public
  hash-submission API or cryptographic/on-chain validation. An owned dispatched
  attempt, delivered command and write-once receipt complete in one transaction.
  Persistence errors propagate and roll back; they are not transport failures.

The immutable claim captures target/token/generation. Its `leaseExpiresAt` is
metadata, never JS-clock authority. Malformed identities and hashes fail before
database IO. Current-token/wrong-generation and future-generation observations
are refused without consuming an attempt. An expired/superseded dispatched sender
may retain only its own observation; it cannot replace a newer command or receipt.
Claimed-only history is never fabricated into unresolved/dispatched history.
If stop evidence arrives after dispatch, acknowledgement retains only the attempt's
delivered observation, not a canonical hash; later reconciliation must obtain the
hash from VMS's SEAL replay (`200-replayed`), not from this refused completion.

Exact completed replay is read-only. A different replay hash reports conflict;
an owned pending command with retained conflicting receipt becomes blocked with
fixed `seal_receipt_conflict`, preserving the immutable hash. The recovery display
allowlist gains that diagnostic only; no SEAL recovery/list/inspect/requeue power.

## Explicit non-goals and activation boundary

There is no runtime importer, worker, HTTP call, signer, heartbeat, recovery CLI,
local-failure disposition, failure/retry orchestration, route, result persistence,
frontend or deployment setting. The pure client/diagnostics (#266/#271) are not
composed into this branch. In particular, callers must not deploy this positive-
acknowledgement subset as a sender before native failure/retry/local-phase handling
and composed acceptance exist.

The retry gap has no default and is durable relative to stored dispatch time.
Neither it nor a lease proves an earlier HTTP/chain operation stopped, authorizes
CANCEL, or establishes a finite route bound. Reviewed C04 measurements/settings
remain a separate activation gate. This repository does not extend voting windows,
reopen motions, automatically cancel them, or invent missing OPEN confirmation.

SEAL completion here acknowledges an anchor transaction only: the motion remains
`SEAL_IN_PROGRESS`. Slice B must separately validate matching tally, policy,
receipt and integrity evidence before storing/displaying a terminal result.

## Verification boundaries

The real PostgreSQL fixtures install the old schema first, create genuine
historical short-window rows, install actual publication migrations, then invoke
scheduled OPEN preparation, OPEN delivery and scheduled close enqueue. Published
deadlines and guards are never edited/disabled. These are lower-level tests, not
the new >=30-minute synthetic demonstration or live provider/chain evidence.

Tests cover malformed input without IO; discovery cursor; concurrent claims;
dispatch-once; generation/token/target refusal; claimed-only and dispatching
takeover; stale own observations; receipt replay/conflict; receipt-write rollback;
busy motion/future due/inconsistent, legacy and future history; post-command/attempt
wait budget expiry; restart-persistent spacing; expiry during an observation-trigger
wait; invalidated OPEN evidence; CANCEL stop evidence; and no result finalization.
No full-stack, live VMS/Fuji, browser, performance bound, hosted CI or deployment-
role acceptance is implied. Larger multi-page fairness and operator recovery remain
composition-level acceptance work, not proven by the single-target cursor test.

## Retained author verification — 27 October 2026

Native Node 24.18.0 / pnpm 10.14.0; task-owned PostgreSQL 18.6:

- **1 focused API validation test and 14 focused PostgreSQL cases** pass.
- **294/294 API/unit**, **329/329 ordinary DB**, then the **same 329/329** under
  isolated publication compatibility pass: zero failures, cancellations or skips.
  These are two runs of one DB inventory, not 658 distinct tests.
- Source/test types, static publication artifact parity, build, Prisma generation/
  validation, fresh actual migration deployment and Prisma-model schema drift pass.
  Native commands were used instead of the Compose-backed Make wrappers.
- Separate disposable negative controls remove the acknowledgement generation
  fence and takeover spacing respectively. Both fail at the intended assertions;
  the retained implementation was never mutated by those controls.

An initial receipt-conflict fixture attempted to keep a lease in terminal state;
the existing lease constraint correctly rejected it. The corrected competing-writer
fixture releases the terminal lease before restoring a matching pending lease.
No production constraint, trigger, migration or implementation was weakened to
permit the fixture. The full suites ran before a test-title-only correction
(`CANCEL stop evidence refuses dispatch`); the assertion/source inventory is
unchanged, with final focused checks on the retained bytes.

This evidence is author-side only, not independent implementation approval or
activation acceptance. Restricted deployment-role, exact-equality clock injection,
multi-target discovery fairness and composed sender failures are not claimed.
Final retained-byte focused checks pass (1 API / 14 DB). Both disposable runners,
the task-owned container and newly pulled image were removed; existing container/
image inventories were preserved. Docker Desktop was left running. No normal
Agora stack, sender, signer or chain execution was started.

## Current-main composition follow-up — 28 October 2026

The repository now inherits #272's documentation-only runbook correction
`3421d35`; executable source, tests and migrations are unchanged from `a5f7e45`.
Before draft publication, a separate **local-only** composition at
`50fc62fb2c61c38a4cc07bedc7a1a3e0b29eb88c` included current main `eb079ef` (#248/#247),
the canonical #251/#252/#253/#264/#262/#266/#263/#268/#271/#272 components and
rebased #257 `9f64645`. The repository source/tests match that tested tree.

Fresh native macOS/PostgreSQL 18.6 execution passed **433 API/unit, 336 DB and
the same 336 publication-compatibility** tests, zero failures/cancellations/skips;
types/artifact parity, build, Prisma generation/validation, fresh 15-migration
deployment and no-drift also passed. No compatibility source fix was required.
The larger totals belong to that composed source, **not** this standalone branch's
inventory or independent review. The composed candidate is not a published mega-PR;
it excludes unmerged #250/#273 and changes only Core relative to main.

This follow-up adds evidence wording only; no unchanged suite rerun is claimed
for the wording commit. All earlier limitations and activation gates remain.
