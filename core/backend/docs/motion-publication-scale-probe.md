# Synthetic publication fanout / lock-budget probe

`pnpm probe:publication` is an opt-in, test-only probe, not part of the regular
test suite or a production benchmark. It runs the unchanged inactive repository
and candidate SQL under the **existing** 3-second lock / 4-second per-statement
timeouts and 60-second interactive transaction limit. No route is registered.

## Reproduction

Use disposable PostgreSQL with CREATE/DROP DATABASE privileges and a
`TEST_DATABASE_URL` whose database name ends in `_test`, as for
`pnpm test:db:publication`. Never point this at production or real-user data.
The helper creates and removes its own uniquely named databases; it checks
publication/journal guard presence and trigger enablement before disposal.

```sh
pnpm probe:publication
```

Default sizes are 10, 100, 500 and 1,000 units, with three samples per fixture.
Test-only `CORE_PUBLICATION_PROBE_SIZES=10,100` and
`CORE_PUBLICATION_PROBE_SAMPLES=1` can bound a smoke run. Sizes must be positive
integers at most 2,000; samples at most five. These settings never reach runtime
composition, change production budgets or select a schema expectation profile.

Each size runs three independent synthetic shapes:

- **owners:** one current owner per unit; OWNER_VOTING.
- **tenant-preference:** one current owner plus one current tenant per unit;
  TENANT_VOTING sends to the tenant only, but locks both accounts.
- **retained-tenures:** one current owner plus five ended owner tenures with
  distinct retained accounts per unit. Only the current owner receives a notice,
  but the conservative lifecycle-lock superset includes every retained account.

Fresh statistics are collected for users, units and memberships after setup.
One disposable database is used per shape/size. Samples use fresh complete drafts
but retain earlier published evidence/notices, so they are sequential samples
with growing retained history, not independent cold-cache samples. Setup,
verification queries and disposal are excluded from elapsed publication time.
Published timing includes the real repository transaction and commit/deferred
checks; exact replay is separately timed.

Every successful sample checks the exact expected membership IDs (not merely
notice count), one real publisher/format/fence journal row, canonical notice time
and motion payload, and no roster/OPEN command. Exact replay must preserve the
entire motion, journal and notice snapshot unchanged. A timed-out publication
must restore the complete pre-attempt snapshot, including the untouched DRAFT.
No history is deleted or trigger disabled to recover from a timeout.

The 4-second statement budget is **not** a 4-second whole-request budget: serial
user-lock statements can each finish quickly while accumulating a longer request.
Replay also traverses the conservative superset before inspecting its journal.
Report both elapsed times rather than declaring a publication over four seconds
invalid solely from wall-clock duration.

In a separate 10-unit fixture, each shape also holds the **last sorted candidate
user** with FOR UPDATE in a separate transaction. The probe observes the actual
PostgreSQL blocking relationship, waits for the repository's default timeout,
checks exact rollback, releases the known blocker, and explicitly retries and
checks complete publication. This deliberately exposes a late lifecycle wait
after earlier account locks, rather than only blocking the organisation first.
It is not automatic-retry permission for application requests.

Output is JSON lines containing aggregate synthetic sizes/timings/outcomes only,
not connection strings, tokens, passwords or account/motion identifiers. Exit 0
means the configured uncontended samples and integrity assertions passed, exit 2
means one or more uncontended publications exceeded the **existing** budget and
rolled back, and exit 1 means an unexpected error/assertion failure. The probe
does not lengthen budgets to turn a failure green.

## Limits and interpretation

On 21 October the owner [agreed the publication operating envelope](https://github.com/mike-k-git/agora/pull/233#issuecomment-6317056685):
**at most 500 units and 3,000 candidate users per organisation, with only one
publication running at a time**. Candidate users include ended-tenure accounts
and the publisher in the conservative lock superset. This is not permission for
1,000 units or concurrent publication. No code cap was requested or added.
The shared organisation lock does **not** serialize publications; one-at-a-time
is an operating condition, not an implemented global/per-organisation queue.

The 500-unit retained-tenure probe has 3,001 candidate users (including the
publisher), one above the agreed envelope. It is nearby evidence, not a claim
that the exact 3,000-user boundary or deployment host has been accepted by tests.
No p95/p99 latency objective or deployment hardware budget was agreed. These few
local samples cannot establish them. No load balancer, HTTP/BFF/browser, external mail, VMS,
worker, signer or WebSocket is exercised. Shared-host/VM scheduling and caching
affect timings. Record environment and whether other test loads were running.

The current repository acquires one sorted lifecycle lock per candidate account,
including ended tenures, before checking replay. The notice trigger recomputes
eligibility for each recipient; the deferred check recomputes the whole audience.
The owner deferred profiling both paths until an organisation exceeds the agreed
envelope **or the first probe run on the deployment host**. This does not answer
the schema review or accept unmeasured concurrent execution. Measurements must
not be used to silently remove validation/fencing guarantees or invent indexes
outside that pending review.

This probe does not measure migration cost on large existing tables, lock queues
under many concurrent publishers, D11 tail latency, constrained deployment disks,
cross-organisation interference, connection-pool saturation or restore behavior.
The existing isolated races and compatibility tests remain separate evidence.
Real-user retention/purge controls and frontend/schema-owner acceptance remain
outstanding regardless of timings. Passing local samples is not activation.

## Local environment — 21 October 2026

Reconciled main `6df815c` / #159 `bd60a8f`; repository/SQL unchanged from the
journal-audit candidate. Node 24.18.0 and PostgreSQL 18.6 in Linux arm64 containers
on macOS Docker Desktop; VM reports eight CPUs and 8,319,770,624 bytes of memory.
PostgreSQL data uses tmpfs, not deployment storage. No CPU/memory quotas are set
on these containers; this is not evidence for constrained evaluation hosting.
The small smoke overlapped regressions; the default measurement run starts only
after those test containers have finished. Other host activity is uncontrolled.

The 10-unit/one-sample smoke exercised all three shapes, their exact replay,
observed late-user contention/default timeout/rollback and explicit successful
retry. Four invalid-setting controls (size 0, size 2,001, a malformed size list,
and six samples) each exited 1 before creating any fixture. Both TypeScript
checks and all normal/candidate-root regressions pass with the probe included.

## Measurements and findings

The first default matrix completed **36/36 publications plus exact replays**,
with zero uncontended budget failures, exit 0. Three additional late-user lock
timeouts retained the exact draft snapshot; all three explicit post-release
retries published correctly. Three samples per row are shown below; medians and
ranges are descriptive, not p95/p99 estimates or acceptance criteria.

| Shape | Units | Candidate users | Publication median [min–max], ms | Replay median [min–max], ms |
| --- | ---: | ---: | --- | --- |
| owners | 10 | 11 | 20.21 [18.12–77.36] | 10.25 [9.75–14.21] |
| owners | 100 | 101 | 75.61 [57.33–76.16] | 25.93 [25.52–35.37] |
| owners | 500 | 501 | 432.56 [430.27–480.22] | 123.50 [119.86–128.27] |
| owners | 1000 | 1001 | 1337.94 [1266.87–1388.60] | 260.36 [234.99–269.10] |
| tenant-preference | 10 | 21 | 19.86 [15.52–33.11] | 9.08 [8.61–9.83] |
| tenant-preference | 100 | 201 | 95.27 [83.73–108.67] | 58.09 [50.35–70.68] |
| tenant-preference | 500 | 1001 | 856.18 [738.41–864.09] | 242.46 [189.61–243.64] |
| tenant-preference | 1000 | 2001 | 3441.76 [2566.79–4566.26] | 727.60 [414.40–846.77] |
| retained-tenures | 10 | 61 | 31.20 [25.33–45.52] | 16.58 [14.95–19.73] |
| retained-tenures | 100 | 601 | 168.78 [164.18–169.83] | 146.69 [125.35–221.99] |
| retained-tenures | 500 | 3001 | 1273.40 [1199.89–1412.89] | 643.76 [572.01–783.66] |
| retained-tenures | 1000 | 6001 | 3237.62 [3207.51–3970.77] | 1148.21 [1139.26–1222.62] |

The harness was then refined to isolate each fault-injection case in its own
small 10-unit fixture. This avoids confusing an uncontended large-fanout budget
failure with the intended lock-timeout/retry assertion. Publication code, SQL,
budgets and the timed measurement path did not change. Final TypeScript checks
pass. The upper-bound probe used `CORE_PUBLICATION_PROBE_SIZES=2000` and
`CORE_PUBLICATION_PROBE_SAMPLES=1`:

| Shape | Candidate users | Observed failure elapsed, ms | Persisted outcome |
| --- | ---: | ---: | --- |
| owners | 2001 | 4691.11 | Exact original DRAFT; no journal/notices |
| tenant-preference | 4001 | 5044.09 | Exact original DRAFT; no journal/notices |
| retained-tenures | 12001 | 7543.59 | Exact original DRAFT; no journal/notices |

All three returned the repository's lifecycle-timeout class and passed exact
rollback assertions; the command deliberately exited **2**, reporting three
uncontended budget failures rather than turning them into successful samples.
Independent 10-unit late-user waits took 3,022–3,034 ms, rolled back exactly and
published after explicit post-release retries. No budget was widened to recover
these failures, and large timed-out attempts were not automatically replayed.

**Conclusion:** this candidate is not proven suitable for arbitrary fanout or
retained-tenure size under its current budgets. Recipient validation/recomputation
and the serial conservative lifecycle-lock superset need owner-reviewed profiling
and design decisions when the owner-agreed profiling trigger above is reached.
Successful 1,000-unit
samples are not a supported maximum; failures at 2,000 on this machine are not a
universal boundary. Do not fix this by suppressing completeness/identity checks,
inventing an asynchronous non-atomic fanout, or lengthening timeouts silently.

Final default-matrix confirmation on the refined harness again passes **36/36
publications + exact replays**, all three separate late-user timeout/rollback/
explicit-retry checks, exit 0. At 1,000 units publication ranges are 1,182–1,199 ms
(owners), 2,386–2,748 ms (tenant preference) and 3,257–3,534 ms (retained tenures);
replay ranges are 207–215, 385–438 and 1,167–1,261 ms respectively. Late-user
timeouts are 3,014–3,048 ms. Differences from the first matrix illustrate why
these small local samples must not be presented as a deployment SLA.
## Exact accepted envelope follow-up — 21 October

An additional opt-in fixture now measures **exactly 500 units / 3,000 distinct
candidate users**: 500 current owners, 2,499 ended-tenure owners and one separate
publisher. SQL-backed fixture assertions check all three counts; the original
default 3,001-candidate nearby fixture remains unchanged.

```sh
CORE_PUBLICATION_PROBE_EXACT_ENVELOPE=1 pnpm probe:publication
```

This mode selects only the 500-unit retained-tenure shape, defaults to three
samples, rejects a conflicting size selection, and retains the unchanged
repository/SQL/timeouts. Each publication validates 500 exact membership notices,
one attributed canonical completion, no roster/OPEN and byte-for-byte replay
evidence. The separate 10-unit late-user lock test still proves timeout, exact
rollback and explicit retry; it is **not** contention at the full envelope.

Local Node 24.18.0 arm64 / PostgreSQL 18.6 Docker tmpfs measurement:

| Sample | Publication ms | Exact replay ms |
| --- | ---: | ---: |
| 1 | 1230.84 | 632.67 |
| 2 | 1111.79 | 584.50 |
| 3 | 1152.75 | 580.91 |

All three pass the existing 3s lock / 4s statement / 60s transaction budgets;
the independent late-user timeout was 3071.64ms with exact rollback. This closes
the exact-boundary fixture gap only. It is not a deployment SLA, schema approval,
host probe, concurrent-publication guarantee or a reason to resume broader
profiling before the agreed trigger.
## Shared-rule extraction regression — 21 October

After generating recipient SQL from the common eligibility definition, reran
only the accepted exact 500-unit / 3,000-candidate fixture as a regression:
three publications 978.39 / 906.83 / 888.52ms; unchanged exact replays 611.11 /
598.49 / 605.92ms. Canonical evidence/500 exact membership notices/no roster or
OPEN and complete replay snapshots pass. Independent 10-unit contention times
out at 3085.63ms, with exact rollback and explicit retry unchanged.

These local Docker/tmpfs samples are not a controlled performance comparison,
deployment SLA or completed profiling. No budgets/guards were relaxed and the
larger default/2,000-unit matrix was not rerun. The agreed profiling trigger and
one-publication-at-a-time assumption remain unchanged; no queue/cap is added.
