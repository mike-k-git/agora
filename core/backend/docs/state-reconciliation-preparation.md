# Inactive state-read / SEAL reconciliation preparation — #192 / #214

Based on main `ab61e8f`, including merged #254 state-read fixtures. Implements
only a pure wire parser and requirement planner in `state-reconciliation.ts`.
Later inactive transport preparation is documented separately in
[state-read-transport-preparation.md](state-read-transport-preparation.md); the
original parser-only scope/evidence below is retained, not retroactively expanded.
Uses the accepted [#212 reconciliation qualifications](https://github.com/mike-k-git/agora/issues/212#issuecomment-6248507228)
and `vms/API.md`'s state-read contract; no VMS internals define wire behavior.

The parser consumes the exact expected motion identity, exact fields, closed
status vocabulary, nullable canonical transaction hash and boolean/null chain
observation. `on_chain` is populated only for anchoring/sealing; for other states
it must be null. A null transaction remains null, not a fabricated receipt.
Authentication/routing and every 5xx remain operator-required even with non-JSON
bodies. Raw errors/details are never returned. 404 cannot recreate an OPEN.

The planner requires a trusted `SEAL_IN_PROGRESS` context and `sealDue: true`.
The future caller must derive due status from native post-lock DB time against
immutable `closesAt`, not JS rounding, a browser or the provider. An observation
then identifies only the next **requirement**, never executes it:

| Provider state | Requirement |
| --- | --- |
| anchoring | Resolve the existing OPEN history, not create another OPEN |
| open | Review/resume the existing already-due SEAL workflow after current fences |
| sealing | Reconcile the pending SEAL; chain true/false/null alone cannot finish it |
| sealed | Validate the matching tally/receipt/decision before publishing results |
| cancelled | Reconcile cancellation against current Core intent/history |

All successful plans have `kind: required`, not success or terminal state. An
anchoring `on_chain: true` is not an accepted Core OPEN. A cancellation may retain
a transaction hash, and an in-flight anchor may land after cancellation; neither
reopens voting. A sealed observation is not verified results. `anchored_tx` is a
roster or decision transaction depending on status; do not compare them as the
same receipt. Chain null is unknown/not checked, never false by default.

## Tests and limitations

The consumer reads all 10 real state files directly, checks GET/path/no-body and
the shared success/operator class, and materializes only the documented hash
matcher. The 7 success fixtures are parsed observations, not authentication or
cryptographic proofs. Additional consumer-only cases cover malformed bodies,
wrong identity, all chain states, nullable hashes, stale/non-due contexts and raw
server errors. No shared fixture/schema or provider file is edited.

No HTTP/signing/token retry, database access/writes, locks, persistence, command
dispatch, public DTO, route, worker, signer registration or state transition.
No #238 behavior or other prepared stack is silently composed here. The #231
tally amendment/consumer is separate and remains required before result use.

Runtime work must authenticate/bound the read, preserve transport/freshness
uncertainty, recheck DB authority/generation/lifecycle/stop evidence and native
deadline under accepted lock order, and atomically fence any later write/send.
The caller must resolve contradictory receipts and older OPEN uncertainty; this
pure planner supplies none of those guarantees. Observation can race any state
change, so it cannot overrule Core intent or authorize reopening voting. Guarded
CANCEL and validated result/receipt/privacy/BFF/browser acceptance remain gates.

## Verification

Local tools-image run on Node 24.18.0 / pnpm 10.14.0: **14/14** focused state
cases and **228/228** full API/unit cases pass, no skips. Source/test types,
build and Prisma validation pass. Six independent disposable-container controls
fail their intended assertions: lost motion binding, non-due context admitted,
cancelled/sealed treated as open, null chain observation defaulted to false, and
upstream error classification lost. Tracked source was never mutated by controls.

No DB/schema change or DB tests, live provider/chain, BFF/browser, hosted-CI or
deployment checks ran for this pure inactive preparation. Direct fixture consumption
is consumer coverage of the merged wire cases, not new provider execution or runtime
activation acceptance. No hosted smoke, push, merge, deployment,
real-user launch or runtime activation is authorized.
