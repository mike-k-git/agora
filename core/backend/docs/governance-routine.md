# Inactive governance routine (#192)

This Core-only preparation fills the missing close-discovery/composition seam
above #264's repository and #277's sender. It does **not** finish or activate the
vote-to-visible-result journey. `index.ts`, `buildApp`, environment settings,
public routes, migrations and provider contracts are unchanged.

## Execution and ownership

`createScheduledCloseService` performs one bounded keyset page of due-close
discovery and calls `prepareScheduledClose` sequentially. Only that repository
can admit closing: it takes motion/command locks and rechecks native database
time, genuinely timely OPEN evidence, immutable schedule and cancellation
precedence. Discovery is never permission to send. Invalid/busy/refused rows
advance the cursor so later motions can progress. A complete short page wraps
the scan. An operator disposition is counted and logged, not a new persisted
condition or an implicit cancellation/recovery action.

`createGovernanceRoutine` owns four exclusively assigned service instances:

1. Scheduled OPEN preparation.
2. Fenced OPEN delivery.
3. Scheduled close preparation.
4. Fenced SEAL delivery.

Every component keeps its own bounded pass, eligibility and persistence checks.
The routine awaits each phase before the next one and shares a single in-flight
promise across callers. Phase failures are recorded as failures with fixed
diagnostics; later phases may still process their own already-durable work.
In particular, failed OPEN discovery must not starve closing or an earlier SEAL.
An earlier phase failure never grants a later phase eligibility. Summaries stay
separate: an acknowledged SEAL is not a finalized result.

Both additions are disabled by default and offer **no timer/start API**. An
explicit test/integration caller must enable the routine and its components.
Do not separately start or invoke its owned components. There is deliberately no
deployment profile or new selected HTTP/lease allowance: synthetic test values
are not #205/C04 measured activation acceptance.

## Shutdown

Stopping prevents later phases and signals every component even if another
component's stop rejects. The parent wait is bounded; a rejected stop reports
`incomplete`, and a child/parent timeout reports `timed-out`, never a successful
drain. A currently running transaction/send
can finish after the caller's wait expires. Timeout is not remote cancellation,
lease revocation, proof of no effect or permission to resend. Restart recovery
uses the existing durable command/evidence fences, not routine memory.

## Acceptance scope

API tests cover disabled defaults, capacity/page validation, keyset wrap,
single-flight/reentrant calls, mutable-page capture, failure isolation,
secret-free diagnostics, stop races and bounded waits.

The database composition test uses real PostgreSQL, native elapsed time, actual
loopback HTTP, separately signed service/user capabilities and real frozen-unit
authorization. Its provider is a **synthetic contract-shaped HTTP server**, not
VMS or a chain. It checks pre-close cast, post-close refusal before the closer,
one durable SEAL/acknowledgement, restart/no reseal, concurrent instances,
late first OPEN/no SEAL and prior cancellation/no competing SEAL. HTTP handlers
also verify motion/command row locks are available with `FOR UPDATE NOWAIT`.

The short-window rows are genuine historical fixtures inserted before the
publication migration. No guard is disabled and no published deadline changes.
They are **not** the required new >=30-minute evaluated vote. Synthetic receipt
hashes are not independently verified Merkle/decision/chain evidence. This is
consumer integration, not frontend/browser/provider/Fuji acceptance.

## Remaining critical path before freeze

- Independently review and land canonical publication/OPEN/ballot/close/SEAL
  dependencies; review-only dependency fixtures are not release merge targets.
- #276 B01/B04/B05: agree immutable aggregate storage/replay, terminal mapping
  and additive legacy compatibility before implementing a result writer.
- #276 B02/B03/B06: settle required chain evidence, verification block/finality/
  reset policy, reviewed Core crypto dependencies and provider/consumer vectors.
- #276 B07 and #191: agree the minimum public result/receipt/ballot adapters with
  Oleksandr; enforce organization result versus frozen-unit receipt authority.
  Existing BFF create/list/ABSTAIN/manual-seal assumptions are incompatible.
- Implement/test that agreed finalizer and scoped reads. Only validated evidence
  may become an outcome; unavailable/finalizing must not become zero results.
- Review actual runtime composition/settings/startup/shutdown and #205/C04
  deployment allowances separately. This file supplies no activation approval.
- Run the real >=30-minute vote → automatic close → SEAL → validated visible
  result and own-receipt journey, including negative privacy/verification cases,
  with the actual services/browser and a verified anchor link for the Fuji demo.

No passing consumer suite or SEAL acknowledgement waives these gates. Without
the owner decisions and real acceptance, freeze readiness remains incomplete.
