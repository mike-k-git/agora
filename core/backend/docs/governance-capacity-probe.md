# Governance scheduler capacity rehearsal

Supports G5 on #132. This opt-in probe runs the actual `createGovernanceRoutine`
cadence/single-flight/phase order and `createApplicationLifecycle` stop/drain
ordering against **synthetic child queues, latency and a pool boundary**.
It is scheduler-model evidence, not production capacity or full G5 acceptance.
No runtime imports, routes, environment defaults, migrations or activation change.

## Run

From `core/backend`, after `pnpm install --frozen-lockfile`:

```sh
pnpm --silent probe:governance > /private/tmp/governance-capacity.jsonl
```

No database URL, VMS, wallet, service key or RPC is needed. The CLI emits JSONL:
environment metadata, each workload/sample, one controlled drain check and a
summary. The default is two samples for six workloads. Change samples with
`CORE_GOVERNANCE_PROBE_SAMPLES=1` (accepted range 1–3).

`CORE_GOVERNANCE_PROBE_WORKLOADS` accepts a JSON array of 1–8 strict objects:

```json
[{"name":"example","itemsPerPhase":20,"pageSize":5,"resultPageSize":2,"cadenceMs":10,"providerDelayMs":2,"proofDelayMs":20,"revisitTargetMs":250,"queueWaitTargetMs":5000,"maxRunMs":30000}]
```

Bounds are enforced before timers start: items 1–500 per phase, page/result-page
1–100, cadence 1–1000 ms, provider/proof waits 0–250 ms each, exploratory targets
1–60000 ms, workload wait 50–60000 ms. The workload wait fails rather than
reporting partial completion. Cleanup still awaits an admitted synthetic item;
the wait bound is not preemption or a forced-termination policy.

Exit 0 means the measurement and invariants completed, including when an
exploratory target was missed. Exit 1 means invalid input, overlap, wrong phase
order, lost work, early pool release or an exceeded workload wait. Read the
explicit target flags and `deploymentBudgetsAccepted: false`; exit 0 is not
activation approval. A single sweep reports a null revisit measurement/target,
not a fabricated zero-wait success.

## Model and metric definitions

Each phase gets an independent finite queue of N items due at the same starting
instant. These are not N motions progressing through a real lifecycle. The four
first phases use `pageSize`; results use `resultPageSize`. Child counter shapes
only satisfy the real scheduler interface; they do not prove delivered OPEN,
acknowledged SEAL or stored results. Synthetic children signal stop immediately;
the actual parent retains its in-flight pass through drain.

- OPEN/SEAL model work waits `providerDelayMs` per item; results wait provider
  plus `proofDelayMs`. Preparation has no database/CPU cost in this model.
- A sweep is all five phases in their real order. Each item admits at most one
  synthetic operation; stop prevents admission of another item or later phase.
- Revisit is start-to-start time for a phase. The combined OPEN/close value is
  the maximum over prepare OPEN, deliver OPEN and prepare close. Visits continue
  after a queue empties: they represent opportunities to discover newly due work.
- Queue wait is starting arrival to an individual item's service start, not its
  finish. The combined value covers those same OPEN/close phases. Per-phase
  queue waits, visits, maximum items per visit, remaining/processed counts and maximum duration are also
  reported, along with all sweep durations.
- The drain check holds an admitted operation until after the parent's bounded
  stop returns timed-out. All five children must be signalled synchronously; the
  synthetic pool must remain held; release permits actual parent completion and
  pool release. Later phases, passes and restarts stay closed.

This excludes real child services, SQL/locks/migrations/discovery cost, roster
CPU, signatures/Merkle/verification CPU, actual HTTP/RPC/finality, failures and
retries, and ongoing arrivals. It cannot establish a production throughput ceiling
or starvation freedom under arbitrary sustained load. The 10/100 ms cadences and
small model waits compress the experiment; they are not proposed deployment
cadences or provider/lease timeouts.

## Local model observations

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

## Proposal for owner review

Carry the independent result-page experiment into a **real-child** rehearsal
before selecting deployment settings. Core, VMS and infrastructure owners still
need to agree the representative due-work mix, roster sizes, arrivals/retries,
provider/finality limits and objectives for oldest-work age/revisit delay. Run
real SQL, proof CPU and HTTP/RPC work under that profile, compare result-page and
cadence combinations, then select joint lease/deadline/process-grace margins.
G5 remains open until that evidence and owner agreement exist. This probe adds
no yielding/concurrency framework and does not enable the inactive owner.


## Regression validation

All 780 Core API tests (including 13 probe checks), source/test typecheck,
migration parity and build pass. Three restored runtime negative controls
are detected: overlapping admission/single-flight removal, premature drain
completion, and wrong phase order. A fourth helper control detects coupling all
phase quotas to the result quota. The CLI also runs with DATABASE_URL and
CORE_DATABASE_URL unset; unknown fields fail with a fixed diagnostic and do not
echo the supplied value. No DB suite, real provider/crypto load, browser,
container/process-grace or deployment acceptance was run for this probe.
