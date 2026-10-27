# Inactive SEAL failure and local disposition persistence — #192 / #265 C02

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
| reconciliation | `seal_reconcile` | Command blocked; never ordinary retry |
| operator | Fixed recognized integrity/invalid-response codes; HTTP 401/403/404/422 and 5xx except 503 | Command blocked; never ordinary retry |

The stored attempt outcome `retry` means retained uncertain work, not a claim that
the original send failed without remote effect. Insufficient funds does not cause
CANCEL; no N-attempt exhaustion, OPEN/reopening or motion-result transition occurs.
Every 500 remains status-first; the writer neither reads nor persists detail bodies.
Unknown, raw, cross-class or extra fields fail validation before database IO.

`finishLocalFailure(claim, { phase, errorCode })` accepts only a trusted known
no-fetch failure. `phase` must match the actual durable `claimed` or `dispatching`
attempt. Codes are `invalid_seal_target`, `invalid_seal_clock`,
`invalid_seal_preparation`, `seal_signing_failure`, `seal_deadline_reached`, and
`seal_credential_expired`. It releases only the matching current lease and returns
the command to delayed pending. **It does not update any attempt field.**

Before permission, history stays claimed with no dispatch/response. After permission
but before fetch, history stays dispatching with its original permission timestamp;
there is no invented HTTP response, retry observation or unresolved-phase rewrite.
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
Local disposition has no remote observation to persist; its command update uses
a fresh native lease predicate after required row waits. Persistence errors
propagate rather than being recast as transport or successful scheduling.

One explicitly supplied `retryGapSeconds` controls the durable retry/local delay;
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

## Verification boundaries

The repository fixtures retain genuine historical pre-publication short windows,
all guards and actual scheduled OPEN preparation/delivery and close enqueue. They
are lower-level synthetic tests, not the new >=30-minute demonstration, real
provider observations, a deployed sender, browser acceptance or chain evidence.
The parent acknowledgement/claim/dispatch regressions remain in the inventory.
