# Inactive SEAL failure and local disposition persistence — #192 / #265 C02

This note records the published #275 persistence snapshot. The subsequent local
manual composition is documented in [`seal-delivery-orchestration.md`](seal-delivery-orchestration.md);
its added orchestration and verification do not retroactively change #275's scope
or transfer approvals between heads.

28 October 2026. Stacked on #274 `429e9a6`. Core-only persistence increment,
implementing the selected [#265 C02/C03 direction](https://github.com/mike-k-git/agora/pull/265).
No new remote retry semantics, SQL/migration/schema, provider/shared artifact,
worker, HTTP/signing, orchestration, result finalization or public recovery API.
This branch deliberately does not import the separately reviewed #266/#271 client
and diagnostic mapper. Future composition must use their trusted captured output.

## Two deliberately separate operations

`recordFailure(claim, diagnostic)` accepts only mapped internal diagnostics:

| Class | Fixed code(s) | Durable effect when admitted |
| --- | --- | --- |
| documented retry | `anchor_insufficient_funds`, `anchoring_incomplete`, `lock_unavailable`, `chain_unavailable` | Same command delayed pending; attempt unresolved with retry observation |
| transport unknown | `transport_failure`, `response_transport_failure` | Same delayed pending, retaining unknown effect with its distinct diagnostic |
| reconciliation | `seal_reconcile` | Admitted command blocked; excluded from ordinary claims |
| operator | Fixed recognized integrity/invalid-response codes; HTTP 401/403/404/422 and 5xx except 503 | Admitted command blocked; excluded from ordinary claims |

The stored attempt outcome `retry` means retained uncertain work, not a claim that
the original send failed without remote effect. Insufficient funds does not cause
CANCEL; no N-attempt exhaustion, OPEN/reopening or motion-result transition occurs.
Every 500 remains status-first; the writer neither reads nor persists detail bodies.
Unknown, raw, cross-class or extra fields fail validation before database IO.

`finishLocalFailure(claim, { phase, errorCode })` accepts only a trusted known
no-fetch failure. `phase` must match the actual durable `claimed` or `dispatching`
attempt. Codes are `invalid_seal_target`, `invalid_seal_clock`,
`invalid_seal_preparation`, `seal_signing_failure`, `seal_deadline_reached`, and
`seal_credential_expired`. It releases only the matching current lease and blocks
the command with a completion timestamp and the fixed diagnostic, preserving its
existing due time. **It does not update any attempt field.** All six codes can
repeat: invalid target/clock/preparation and signing configuration can stay broken;
deadline and credential expiry can recur on every attempt under unchanged budgets
or signer latency. None authorizes an indefinite automatic local retry loop.
Repair and separately reviewed operator requeue are required, without adding
counters, retry exhaustion, CANCEL or invented remote observations.

Before permission, history stays claimed with no dispatch/response. After permission
but before fetch, history stays dispatching with its original permission timestamp;
there is no invented HTTP response, retry observation or unresolved-phase rewrite.
Because the lease token is released, a later claim does not relabel that historical
dispatching attempt as unresolved. A future SEAL inspector must distinguish this
retained permission/no-fetch history from takeover's unresolved remote-effect history.
The command retains the fixed local diagnostic. That diagnostic does not itself
prove no-fetch; future orchestration must route only trusted client/preparation
facts here. Once fetch is entered, timeout/abort/transport rejection belongs to
`recordFailure`'s unknown class, never this API. Neither method is a public route.

## Fences, replay and timing

Both operations capture validated primitives before waiting and reuse #274's
motion → deterministic commands → current/supplied attempts lock order. They
recheck exact SEAL target, generation, native current lease, genuine closing/timely
OPEN/frozen evidence, absent stop intent, native history and receipt absence.
State reads alone grant no authority. Retained receipts are never cleared, replaced,
requeued or downgraded by failure handling.

A wrong active generation or a future generation refuses without consuming an
observation. A claimed-only attempt cannot report a remote failure. A stale or
otherwise inadmissible dispatched sender may retain only its own permitted immutable
observation; it cannot change canonical command state, error, lease, receipt, retry
time or newer attempt. Local stale/inconsistent/observed/mismatched-phase calls
refuse without attempt writes. A repeated local completion never slides a retry
deadline after its lease has been released. Exact remote replay is read-only;
different already-observed diagnostics report conflict without replacing history.

Remote observation and command disposition share one transaction. The command's
native acceptance clock is sampled **after** observation persistence, so an
observation-trigger wait may exhaust the lease and reject canonical completion
while retaining that own observation. Command-write failure rolls back both.
If the lease expires before command acceptance, even an operator/reconciliation
observation cannot install a hold: the command stays pending and a later eligible
claim can send SEAL again. A repeat after a reverted anchor may spend gas; the
observation is not proof that a blocked command disposition was applied.
Local disposition has no remote observation to persist; its command update uses
a fresh native lease predicate after required row waits. Persistence errors
propagate rather than being recast as transport or successful scheduling.

One explicitly supplied `retryGapSeconds` controls the durable remote retry delay;
there is no deployment default. Use native `GREATEST` to preserve any later existing
`next_attempt_at` with its original submillisecond precision. #274 additionally
checks dispatch-relative spacing from retained history on claim and permission,
so restart or lease expiry cannot reset it. C04 must still establish reviewed
allowances/margins. Spacing mitigates overlap/gas waste; it does not prove remote
quiescence, a finite route bound, or CANCEL authority.

The recovery display allowlist gains only these fixed diagnostics. Recovery kinds,
reasons, command transitions and CLI authority remain unchanged; SEAL inspect/
requeue is unsupported. Blocked reconciliation/operator commands are excluded from
ordinary claims across restart. Recovery/finalization require separate review.

**Activation gates:** provide reviewed SEAL inspect/requeue/reconciliation and
land the lost-anchor recovery tracked in [#205](https://github.com/mike-k-git/agora/issues/205)
and [#290](https://github.com/mike-k-git/agora/pull/290) before enabling a sender.
A VMS 500 can follow a committed anchor; a blocked command is not evidence of no
remote effect. Reconciliation must recover the canonical receipt through SEAL
replay and verify chain evidence rather than cancel, reopen or blindly requeue.
This preparation does not add that operator authority.

## Verification boundaries

The repository fixtures retain genuine historical pre-publication short windows,
all guards and actual scheduled OPEN preparation/delivery and close enqueue. They
are lower-level synthetic tests, not the new >=30-minute demonstration, real
provider observations, a deployed sender, browser acceptance or chain evidence.
The parent acknowledgement/claim/dispatch regressions remain in the inventory.

Five disposable-copy negative controls fail at the intended PostgreSQL assertions:
reconciliation hold softened to retry; local claimed history given a fabricated
dispatch permission; expired ownership admitted after observation wait; active
generation checks removed; and an existing later local retry deadline shortened.
The retained implementation was not mutated by these controls; the restored five
control-target DB checks pass. Exact-equality clock injection, deployment-role
acceptance, live provider/Fuji and a composed HTTP-to-DB sender remain unclaimed.

## Retained standalone author verification

Native macOS Node 24.18.0 / pnpm 10.14.0, task-owned PostgreSQL 18.6. Exact tested
implementation/source/tests: `6defa60ee82716891b197958a8342c8e8100164b`.

- **3/3 focused API + 42/42 focused DB** (including the parent's 14 cases).
- **296/296 API/unit, 357/357 ordinary DB, then the same 357/357 publication
  compatibility** inventory. Zero failures, cancellations or skips. These are
  two DB executions, not 714 distinct tests; historical upgrade fixtures retain
  their selected old schemas.
- Source/test types, static publication artifact parity, build, Prisma generation/
  validation, actual fresh 15-migration deployment and Prisma-model no-drift pass.
  Native commands were used instead of the normal Compose-backed Make wrappers.
- The five negative controls above were restored and their five selected DB
  assertions pass. No production implementation fix or guard weakening was needed
  after the initial focused run. Evidence wording is added after these checks;
  no unchanged suite rerun is claimed for wording-only commits.

Covered: every selected retry/unknown code; reconciliation and representative
operator holds; both actual local phases; local/remote replay; wrong/future active
generation, token and target; stale own observations; stop intent; retained receipt
and contradictory history; command/attempt waits crossing expiry; expiry during
observation persistence; exact native later-deadline preservation; local/remote
rollback; concurrent completion once; input mutation; restart and same-command
retry without fabricated CANCEL, reopening or final result. This is author-side
evidence, not an independent approval of this new increment or its parent #274.

## Separate local composition verification

Exact composed source `ebb6e511868556278ca59554c0e581c1d5fe36aa` combines this
implementation with the prior current-main candidate `aa67368` (main `eb079ef`,
the canonical prerequisite stack and rebased #257). It adds 19 author-side input
compatibility probes: all 17 actual merged SEAL fixtures through the existing
client/mapper, both mapped transport-unknown causes, and all local codes with a
separately supplied durable phase. Success receipts stay separate; no fixture is
replaced or made into a result. This validates the persistence input boundary,
not a running HTTP-to-DB orchestration service.

That composed tree passes **19/19 compatibility probes, 454/454 API/unit,
364/364 DB and the same 364/364 publication compatibility**, zero failures,
cancellations or skips; types/artifact parity/build/generation/validation/fresh
15-migration deploy/no-drift pass. These larger inventories are composed-tree
evidence, not this standalone branch's totals or independent approval.
Repository/schema/test bytes match the standalone implementation. The overlapping
#271 recovery display allowlist additions were deduplicated in the local composed
Set without changing its recognized members. An initially redundant unreachable
type branch in the author probe was removed; no production compatibility fix was
required. The composition and its extra probe are local-only, not a published
mega-PR or runtime integration. No frontend, infrastructure or provider edits.

After byte-parity/result verification, both disposable runners, the separate
control copies, synthetic PostgreSQL databases/container and newly pulled image
were removed. Container/image/volume inventories match the pre-task baseline;
Docker Desktop remains running and existing credentials/resources are untouched.
The implementation and composed probe remain committed locally only. No push,
merge, normal-stack startup, deployed settings or runtime activation occurred.
