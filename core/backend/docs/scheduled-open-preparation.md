# Scheduled OPEN preparation — #189

Status: Core-internal candidate, not runtime activation. `index.ts`, `buildApp`,
environment/Compose settings and the VMS contract are unchanged. The service is
disabled by default. This does not close #189 or imply browser acceptance.

Reconciled with main `f0041bd`. The
[first confirmation/cancellation slice](open-confirmation-first-slice.md) now adds
write-once DB-clock confirmation and audited operator cancellation under the
[22 October decision](https://github.com/mike-k-git/agora/pull/210#issuecomment-6338218766).
It implements the first E1–E3/E9–E10/E12 scope, not condition discovery, the CANCEL
sender or the entire historical E1–E18 design. Review and activation remain
separate; preparation and delivery are still not started by the application.

## Candidate behavior

- Each pass discovers at most 100 due `PUBLISHED` motions using the database
  clock, excluding expired windows, cancellation metadata and existing OPEN
  snapshots/commands. UUID keyset traversal continues between bounded passes;
  after exhaustion it restarts. A bad record cannot monopolize the first page.
- Discovery is advisory, not authority. Preparation reuses the existing atomic
  roster/OPEN transaction and lock order: organization membership coordination,
  motion row, sorted user lifecycle locks. Status, schedule and cancellation
  metadata are checked under the motion lock. Historical publication evidence
  is not required: legacy PUBLISHED rows retain the accepted freeze boundary.
- The candidate samples a millisecond database timestamp after acquiring the
  motion lock. This is the actual preparation boundary, not a backdated
  `opensAt`. Temporal membership uses that timestamp, with the existing
  post-user-lock active-account check. The live database deadline is checked
  again after roster/user waits and after artifact insertion. Expiry observed
  after insertion rolls back both artifacts; physical commit timing is not a
  hard real-time guarantee.
- Preparation creates one immutable snapshot and one durable OPEN command, or
  neither. Concurrent preparations serialize; exact repeats retain the original
  artifacts. No network I/O, status promotion, fabricated publication history,
  notifications, cancellation or result generation takes place here.
- A queued cancellation that wins the motion lock prevents preparation. If
  preparation wins, subsequent operator cancellation reinspects whether any attempt
  ever reached dispatching. Proven no-dispatch preparation can abort locally with
  durable dispatch inhibition; possible dispatch takes the guarded remote route.
- Invalid rosters and bounded contention are isolated per candidate. Records
  are retried on later sweeps. Restart needs no in-memory timer reconstruction:
  discovery finds overdue, still-live motions without committed artifacts.
- Single-flight passes, idempotent start, bounded stop and sanitized logs follow
  the existing OPEN worker pattern. Stop does not cancel a transaction already
  in flight; that bounded transaction may still commit its durable artifacts.

The existing explicit `freezeRosterAndEnqueueOpen({ motionId, frozenAt })` path
keeps its prior semantics, including caller-supplied time and exact replay.

## Activation and decisions still outstanding

- VMS confirmed the provider boundary and leaves roster sampling to Core on
  [#210](https://github.com/mike-k-git/agora/pull/210#issuecomment-6248862181).
  Candidate preparation-time sampling does not reconstruct historic state at
  `opensAt`; Core/deployment acceptance remains distinct from VMS non-objection.
- This scheduler is polling/best-effort, not an exact-time guarantee. Capacity,
  polling interval, query/index performance and monitoring require deployment
  acceptance. A pass has a bounded number of candidates, not a global wall-time
  deadline; each preparation has existing transaction/lock bounds.
- Reconcile publication (#168/#169), scheduled-window requirements (#188) and
  the #192/#223 direction: first confirmation at/after close retains receipt but
  produces no SEAL/result; explicit operator cancellation follows. Genuine
  pre-close confirmation replay is preserved. This preparation code does not
   itself perform completion/cancellation. The linked first slice implements those
   guards separately; neither extends `closesAt` or promises 30 usable voting minutes.
- Before constructing/starting delivery, reassess #205 recovery timing and test
  the owner-confirmed #206 90-second request / 180-second lease profile. A caller
  timeout remains ambiguous; it does not prove non-broadcast or safe cancellation.
- Current candidate completion uses the post-lock DB acceptance sample and the
  immutable first-confirmation pair before PUBLISHED promotion, with durable
  cancellation suppression. Do not activate it merely because these tests pass.
  Frontend/provider/consumer and deployment failure/recovery acceptance are
  still required before activation. No shared defaults or contracts are amended
  by this candidate.
