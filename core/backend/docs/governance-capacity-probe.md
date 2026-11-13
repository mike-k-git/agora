# Governance scheduler capacity rehearsal

Supports G5 on #132. The probe runs the actual governance routine and application
lifecycle against synthetic independent stage queues, latency and a pool boundary.
It does not run real children, SQL, HTTP/RPC, proof CPU or a chain. G5 and actual
activation remain open. No runtime source, route, provider contract, schema,
deployment setting or key handling changes.

## Provider and chain distinctions

The initial #350 model assigned one provider cost to OPEN, SEAL and tally, then
added proof cost to results. A result could therefore never cost less than OPEN;
that restriction could not represent the Fuji case described in
[Mikhail's review](https://github.com/mike-k-git/agora/pull/350).

The current strict input separates `openDelayMs`, `sealDelayMs`, `tallyDelayMs`
and `proofDelayMs`. OPEN and SEAL can dominate while tally/proof are cheaper.
It also separates `openPageSize`, `sealPageSize` and `resultPageSize` from the
preparation `pageSize`; comparisons vary OPEN and SEAL pages as well as results.

`chain` is an explicit **model label**, either `anvil` or `fuji`; it is not a
validated deployment profile. Anvil (31337) is a useful comparison, but its
immediate mining, VMS finality-wait omission and Core `latest` proof reads do not
establish Fuji performance. The real-child rehearsal must target **Fuji (43113)**,
the same chain as G4/G8, under the reviewed contract/writer/RPC/finality profile.

The default Fuji scenarios use successful 7 s or 16 s OPEN/SEAL hypotheses from
the owner review. They are not new live observations or worst-case bounds.
The 100 ms tally and 200 ms proof waits are exploratory inputs, not provider
measurements. Tally does not wait for a new transaction/finality: VMS rebuilds
the sealed root and verifies the signature. Proof RPC time is separate; proof
CPU remains excluded. The all-success/no-retry model cannot predict 503s,
failed sends, 15 s finality timeout rates or operational lease margins.

## OPEN objective: share of the voting window

The real-run objective should be an owner-agreed maximum fraction of the
scheduled window lost before a timely Core OPEN, not just a queue-wait target:

`windowUsedPercent = 100 * (Core timely-OPEN completion - opens_at) / (closes_at - opens_at)`

The model treats each item as due at starting time and uses the end of its
synthetic OPEN operation as the completion proxy. It includes queue + operation
wait, and reports maximum share, an exploratory target flag and late completion
count. Completion **at** the closing boundary is too late (`<`, not `<=`).
Late synthetic work is still drained and reported; no real motion is opened.
The input enforces a window of at least 30 minutes. `openWindowTargetBps=1000`
means a 10% comparison target, not an accepted policy or activation threshold.
Actual Core DB completion, authorization and native-clock timeliness checks are
not simulated: real-run evidence must record their outcomes separately.

An input-only serial lower bound is also reported: `itemsPerPhase * openDelayMs`.
For 100 successful OPENs at assumed 7 s/16 s each, OPEN service alone is
700 s/1600 s (11.67/26.67 minutes), or 38.89%/88.89% of a 30-minute window.
Those arithmetic lower bounds omit SEAL/results, discovery, retries and overhead.
Changing page size may improve revisits while leaving this total cost intact.

## Run and time domains

From `core/backend`, after `pnpm install --frozen-lockfile`:

```sh
pnpm --silent probe:governance > /private/tmp/governance-capacity.jsonl
```

The default is two serial samples for six workloads: an Anvil comparison, Fuji
7 s and 16 s hypotheses, smaller OPEN+SEAL pages, smaller SEAL pages alone and
smaller result pages alone. The run takes a few wall minutes. No database URL,
VMS, RPC, wallet or service key is required. Samples can be set to 1–3 with
`CORE_GOVERNANCE_PROBE_SAMPLES`.

`CORE_GOVERNANCE_PROBE_WORKLOADS` accepts 1–8 strict objects:

```json
[{"name":"fuji-example","chain":"fuji","itemsPerPhase":100,"pageSize":10,"openPageSize":10,"sealPageSize":2,"resultPageSize":10,"cadenceMs":1000,"timeScale":100,"openDelayMs":7000,"sealDelayMs":7000,"tallyDelayMs":100,"proofDelayMs":200,"votingWindowMs":1800000,"openWindowTargetBps":1000,"revisitTargetMs":60000,"queueWaitTargetMs":180000,"maxRunMs":60000}]
```

All workload delays, cadence, windows, measured phase/queue/request times and
`elapsedMs` are in **model milliseconds**. Waits/cadence are divided by
`timeScale`; measured wall durations are multiplied by it. `timeScale=100`
compresses a 7 s operation to a 70 ms timer. `wallElapsedMs` and `maxRunMs` are
wall milliseconds. The separate `synthetic-drain` record also uses wall time.
Timer granularity, scheduling jitter and bookkeeping overhead are amplified by
scaling; converted timings are model observations, not Fuji predictions.

Bounds: 1–500 items per phase; each page 1–100; request/proof inputs 0–120000 ms;
window 1800000–604800000 ms; target share 1–10000 basis points; scale 1–1000;
cadence 1–86400000 model ms scaling to an integer wall ms; exploratory time
targets 1–604800000 ms; workload wait 50–60000 wall ms. Each combined model
operation's configured timer wait must scale to at most one wall second. A wait bound fails rather than
claiming partial completion; cleanup still awaits the admitted operation.
The old common `providerDelayMs` input is rejected rather than silently reused.

Exit 0 means measurements and invariants completed, even if targets were missed
or model OPENs were late. Exit 1 indicates invalid input, overlap, wrong order,
lost work, early pool release or an exceeded workload wait. Read the explicit
miss/late counters and `deploymentBudgetsAccepted: false`. A single sweep has
no measured revisit interval and reports null, not zero-wait success.

## Evidence emitted

Each phase has an independent finite queue due at the same initial instant;
these are not the same motions flowing through five real lifecycle stages.
Preparation has no SQL/CPU cost in this model. Real children, locks/discovery,
roster/cryptographic CPU, ongoing arrivals, errors/retries and real chain work
remain excluded. Synthetic child summary counters are not evidence of delivered
OPEN, acknowledged SEAL or stored results.

Each sample reports sweeps, maximum active phase work, independent quotas and
configured item costs; per-phase visits, maximum items per visit, processed and
remaining counts, phase times, queue waits and revisit intervals; OPEN-window
share/target/late counts; and **every synthetic OPEN/SEAL request** with ordinal,
configured delay, queue wait, duration and completion time. Queue wait ends at
service start; window share uses completion. Combined OPEN/close metrics cover
prepare OPEN, deliver OPEN and prepare close. Empty-queue revisits represent
opportunities to discover newly due work.

The held-work check signals all five children synchronously, lets stop reach its
bound, retains the synthetic pool until actual parent completion, then verifies
that later work cannot start. This does not establish a process grace budget.

## Current local observations

Source: main `53141d2` plus this follow-up, Node 24.18.0 on arm64 Apple M1
(eight logical CPUs), two serial samples per workload on a normally running host.
Converted maxima below are observations from scaled timers, not Fuji predictions,
worst-case bounds or statistical percentiles. All queues cleared with one active
phase operation. Targets are exploratory; a completed run is not acceptance.

| Model | Items/phase | OPEN/SEAL/result page | Scale | Max OPEN window % | Late OPENs, sample 1/2 | Max revisit, model s | Max total, model min | Max wall s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| anvil-model | 20 | 5/5/5 | 1 | 0.02 | 0/0 | 0.14 | 0.01 | 0.56 |
| fuji-7s | 100 | 10/10/10 | 100 | 76.58 | 0/0 | 145.88 | 24.21 | 14.53 |
| fuji-16s | 100 | 10/10/10 | 100 | 171.68 | 40/40 | 325.99 | 54.24 | 32.54 |
| fuji-small-open-seal | 100 | 2/2/10 | 100 | 80.89 | 0/0 | 32.89 | 24.50 | 14.70 |
| fuji-small-seal | 100 | 10/2/10 | 100 | 48.40 | 0/0 | 89.60 | 24.52 | 14.71 |
| fuji-small-results | 100 | 10/10/2 | 100 | 75.26 | 0/0 | 143.34 | 24.47 | 14.68 |

The 7 s model used up to 76.58% of the 30-minute window for its last OPEN. The
16 s model produced 40 late OPEN completions in each sample, with the last at
171.68% of the window. This illustrates a backlog risk under the stated success
hypotheses, not observed production/Fuji failure rates.

Keeping OPEN=10 and reducing only SEAL from 10 to 2 reduced maximum OPEN window
use to 48.40%. With SEAL=2, reducing OPEN from 10 to 2 instead increased it to
80.89%: more frequent interleaving does not necessarily clear a fixed OPEN backlog
sooner. Reducing only result pages reached 75.26%, a much smaller change than in
the old result-dominated model. The page/cadence decision therefore needs both
revisit and voting-window evidence, including actual provider failures/retries.

All ten Fuji-labelled samples missed the exploratory 10% OPEN-window target;
eight samples missed the revisit target. There were 80 late synthetic OPENs
across the two 16 s samples. Every individual synthetic OPEN/SEAL duration is
in the raw JSONL retained locally and reproducible with the command above.
The held-work drain check still retained the synthetic pool past the stop wait.


## Real-child Fuji rehearsal proposal

Core, VMS and infrastructure owners must agree workload mix, roster size,
arrivals/retries, trusted Fuji profile and the maximum acceptable OPEN-window
share before enablement. Vary OPEN, SEAL and result pages independently, together
with cadence; result-page reduction alone cannot address chain-bound OPEN/SEAL
cost. Anvil is a comparison, not a substitute for Fuji/G4/G8 evidence.

Core should record the duration of **each actual OPEN and SEAL request**, including
signing/transport reads, plus a separate durable-completion/timeliness outcome.
Correlate synthetic case/motion IDs with VMS records without logging credentials,
raw URLs, subject identifiers or private payloads. Record scheduled opens/closes,
queue wait, request duration, Core timely-OPEN decision and window share; do not
count HTTP 200 alone as a timely Core OPEN. Mikhail will count 15 s finality
timeouts and failed sends in the VMS log. Preserve pending/retry/operator outcomes
and correlate them with the Core request record, rather than excluding failures
from latency totals. Agree lease/deadline/process-grace margins from that evidence.

These changes prepare the rehearsal; no actual Fuji call, chain transaction,
real DB/child-service load, browser or deployed recovery test is run here. G5,
G4/G8 and production budget/activation acceptance remain separate gates.

## Historical #350 observations

These preserve the original unscaled, common-provider model. They are not
the current Fuji-labelled comparisons above.

Source: main `b2bd1bb` plus this probe. Node 24.18.0, arm64 Apple M1, eight logical
CPUs, two serial samples per workload on a normally running host. Values below
are observed maxima across those two samples, not worst-case bounds or statistical
percentiles. Run the probe separately from the test suite when comparing timings.
The exploratory comparison targets are 250 ms OPEN/close revisit and 5000 ms
OPEN/close queue wait; neither target is an owner-approved objective.

| Workload | Items per phase | Other/result page | Cadence ms | Provider/proof model ms | Max sweep ms | Max OPEN/close revisit ms | Max OPEN/close queue wait ms | Max workload ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| small | 20 | 5/5 | 10 | 2/0 | 35.03 | 42.98 | 135.46 | 159.09 |
| backlog | 100 | 10/10 | 10 | 2/0 | 73.64 | 81.87 | 677.43 | 721.10 |
| slow-proof | 100 | 10/10 | 10 | 2/20 | 275.18 | 286.60 | 2548.13 | 2796.03 |
| slow-proof-small-result-page | 100 | 10/2 | 10 | 2/20 | 95.91 | 103.46 | 881.25 | 3132.92 |
| slow-proof-results-2-cadence-100 | 100 | 10/2 | 100 | 2/20 | 93.45 | 102.59 | 931.40 | 4991.63 |
| slow-provider | 100 | 10/10 | 10 | 10/0 | 360.06 | 371.62 | 3183.47 | 3401.32 |

All queues cleared with a maximum of one active phase operation. Slow-proof and
slow-provider pages of 10 exceeded the exploratory revisit target in both
samples (four misses total); no OPEN/close queue-wait target was exceeded.
Holding the other limits fixed and reducing only results from 10 to 2 improved
OPEN/close revisits and queue waits, with more sweeps and a slightly longer total
drain. Increasing cadence from 10 to 100 ms with that small result page added
idle time and lengthened total backlog completion. None of this establishes a
production value: real discovery/DB/CPU costs omitted here may change the tradeoff.

The separate held-work run signalled all five children, reached the stop wait
bound, retained the synthetic pool, then released it after the held work finished.
The emitted times are observations, not an accepted process grace period.


## Follow-up regression validation

All 796 Core API tests (including 29 probe checks), source/test typecheck,
migration parity and build pass. Five restored negative controls detect an OPEN
cost coupled to tally, a result cost coupled to OPEN, coupled OPEN/SEAL quotas,
an inclusive close boundary and window share calculated from request start
instead of completion. The Fuji-labelled CLI smoke runs without database
configuration; legacy/unknown fields fail without echoing values. No DB suite,
real provider/chain/crypto load, browser, deployed grace or recovery acceptance
was run for this follow-up.
