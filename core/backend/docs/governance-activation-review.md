# Trusted configuration, ownership and activation review

31 October 2026 — #295 / #132. Review outcome: keep inactive. No environment
loader, deployment values, startup wiring or provider contract is introduced.
Constructor validation is not acceptance of a complete deployment profile.

## Trust and configuration inputs

| Input | Required authority and consistency | Current enforcement / remaining gate |
|---|---|---|
| VMS base URL | One server-owned VMS deployment shared by OPEN, SEAL and tally; never request/receipt-selected | Constructors reject credentials/fragments and unsuitable URL shapes. Independent options can still point at different deployments: future composition must check/profile this. |
| Service signing key | Ignored local configuration or existing Vault delivery; matches that VMS deployment's service public key | P-256 checked. Core governance uses service ES256 / voting-service+jwt / core issuer+subject / open-seal audience. Keep the accepted 240-second profile; OPEN's configurable lifetime is not permission to select another profile. |
| Other secrets | User signing, erasure signing, Core auth and chain wallet remain distinct roles | Governance must not receive the VMS wallet private key or substitute user/erasure keys. Do not log config, credentials or raw errors. No hardcoded deployment values. |
| RPC, chain, contract and writer | Server-owned trust profile, independent of the tally/explorer | Fresh node chain/writer/commitment checks are implemented. Treat the whole RPC URL, including any query credentials, as sensitive. Test fetch/clock seams are not runtime inputs. |
| Chain finality profile | Anvil 31337/latest or Fuji 43113/finalized; actual reviewed deployment evidence | Do not toggle Fuji finalized-acknowledgements merely because #283 merges. #283/#290 rollout and bounded cross-node lag behavior still require agreement and rehearsal. Stored results are not re-verified after a reset. |
| Capacity and DB bounds | Server-owned page/batch/frozen-unit/body limits | Counts come from frozen Core evidence, never provider/account counts. Constructor ceilings are not measured production capacity. Measure roster CPU and maximum supported publication contexts. |

Secrets stay in ignored local configuration, Vault/secret delivery or process
memory. Persist only the accepted non-secret chain/result evidence. An unsigned
anchor hash is not a verified public link: optional B02 receipt/log verification
and B07 public DTOs remain separate from required commitment verification.

## Exclusive ownership and lifecycle

Core owns one app-level governance instance and exactly one instance of each of
its five children. The parent is the only caller of their passes/stops. Do not
also invoke child `start()` timers or expose child instances to another loop.
Instance identity is captured, but exclusive ownership is a construction rule,
not currently enforced by a composition factory. A typed `Services` object alone
is not runtime configuration validation or proof of exclusive ownership.

The app owns the shared Prisma pool. Children borrow it and never disconnect it.
Service HTTP clients/signers and verifier context are private to this lifecycle.
Fresh instances resume from durable command/receipt/aggregate evidence; in-memory
cursor/handles are not recovery authority.

Required future shutdown order:

1. Stop outer scheduling and reject new governance/admission work; synchronously
   signal all background owners before awaiting any one drain.
2. Stop the governance parent (it signals every child synchronously), and track
   the actual in-flight parent pass separately from its bounded stop wait.
3. Treat timed-out/incomplete as unresolved work, not quiescence. A result commit
   already admitted may finish. Do not disconnect Prisma solely because `stop()`
   returned: its timed-out result does not expose or await all late completion.
4. Close request/background users of the shared pool and disconnect only after
   actual work settles, or follow an explicit bounded forced-termination policy.
   Forced termination requires durable recovery checks, not an assumption of no
   remote effect. Configure process/container grace to cover the chosen policy.

Governance is absent from current startup; existing shutdown wiring does not
implement this order. No governance-specific grace profile was found in the
tracked Compose configuration inspected. Do not inherit an assumed platform
stop/read default as an accepted governance budget.

## Budget relationships — implementation facts, not deployment values

Let `D = maxWait + transactionTimeout = 5,000 + 60,000 ms`, the configured Prisma
allowance used in component floor checks. It is not a measured wall-clock bound.
Adapter query timeout is 5,000 ms; normal lifecycle statement/lock defaults are
4,000/3,000 ms. Multiple statements, pool waits, CPU and cleanup still matter.

| Component | Current relationship / bound | Acceptance still needed |
|---|---|---|
| OPEN delivery | `minimumRemainingSeconds = ceil((Topen + D + 5,000)/1,000)`; lease strictly exceeds it; repository rechecks remaining native lease | **OPEN transport is not a total bounded operation**, so the configured floor cannot establish a safe deployment allowance. |
| SEAL delivery | `minimumRemainingSeconds*1,000 > Tseal + D`; lease strictly exceeds allowance; native post-wait dispatch permission | Select measured C04 allowance with queue/contention/finality/signing/response margins, not the arithmetic floor or a five-run maximum. |
| SEAL/tally transport | Explicit total deadlines below 240,000 ms; 16,384-byte response limit | Reviewed deployed values and concurrent-load behavior; no automatic ballot-style replay policy may be inferred. |
| Decision proof | Whole RPC proof deadline 1–120,000 ms; per-response byte bound 256–1,048,576; frozen-unit capacity 1–100,000 | Trusted profile, CPU cost, provider lag/finality and supported capacity measurements. No bearer/cookie inheritance or redirects. |
| One result | Capture + tally + proof + commit; nominal allowance includes two DB transactions, both network budgets and CPU | No single total result-pass deadline exists. Do not advertise one from individual timers. |
| Sweep | Sequential per-phase count bounds; result/close pages 1–100; only one in-flight routine pass | Large pages or slow proofs can delay the next OPEN/close sweep. Choose and measure capacity/latency objectives, or add a reviewed yielding bound if necessary. |
| Shutdown | Parent/close/SEAL/result waits bounded to configured 1–300,000 ms; OPEN children return void after their own wait | Parent also tracks its in-flight pass. Match child waits, actual remaining work and process grace; short waits may legitimately time out. A successful wait return is not remote cancellation. |

No numeric deployment defaults are selected here. Cadence must skip/coalesce an
active pass rather than overlap owned children. Phase `completed` means the pass
settled, not that all candidates succeeded: inspect pending/operator/failed and
acknowledged-versus-stored counters separately.

## Concrete findings

**R1 — fixed in this pass:** OPEN could begin HTTP after stop arrived during the
await of `beginDispatch`. Added a post-permission stopped check. The targeted
regression fails on the original source (one send instead of zero) and passes
with the guard. The durable attempt phase is retained; no response or remote
cancellation is fabricated. Wire, retry and token policy are unchanged.

**R2 — blocks activation:** OPEN creates its abort timer after signing, awaits
fetch/body without its own total deadline race, does not reject a late parsed
success, and has no response byte cap. A disposable probe with a fetch that
ignored abort observed a 5 ms nominal timeout still pending after 30 ms, then
returning success; a 32,846-byte body was also accepted. This is a controlled
consumer finding, not measured live-VMS behavior. Next Core fix must cover
signing/pre-send/header/body, late outcomes, exact UTF-8/byte limits and credential
age while preserving accepted response classification and idempotent OPEN rules.
Any shared auth/timeout/retry contract change needs provider/consumer agreement.

**R3 — blocks activation:** no accepted app-level configuration/ownership/grace
profile exists. The routine cannot enforce that five independently supplied
services use coherent endpoints, credentials, budgets and exclusive ownership.
The future lifecycle owner must retain the actual running pass across a timed-out
stop, rather than close the database beneath unresolved work.

## Remaining activation gates

- [ ] G1: Canonical Core parents and #295 independently approved/landed in order;
  preparation branches are not release merge targets (#251 remains first gate).
- [ ] G2: Fix R2 OPEN transport bounds with targeted negative controls and actual
  service contention/deadline checks. R1 is fixed; it does not close this gate.
- [ ] G3: Review one server-owned configuration/ownership construction path;
  fail closed on missing/inconsistent values, keep secrets local/Vault, and keep
  runtime wiring disabled until accepted. Core owns implementation; existing
  VMS/infra owners review their shared key/deployment/budget boundaries.
- [ ] G4: Agree deployed chain/finality/lag behavior and C04 allowances using
  #283/#290 and real provider evidence; select no profile from synthetic tests.
- [ ] G5: Establish pass fairness/capacity objectives, cadence and backlog/age
  monitoring under contention. Page/constructor ceilings are not an SLA.
- [ ] G6: Test actual startup/shutdown/process-grace and shared-pool ordering,
  including timed-out stop, late DB commit and forced termination/restart.
- [ ] G7: Fresh/upgrade migrations under intended DB roles (#181/#10), clean-clone
  deployment/runbook rehearsal (#190/#198), retaining rollback/recovery evidence.
- [ ] G8: Scoped ballot/result/receipt adapters and B07 consumer agreement; real
  >=30-minute services/browser journey, negative authorization/proof checks and
  measured Fuji acceptance. Synthetic-only rehearsal is not real-user release.

Validation for R1: 598 API tests and 79 focused governance/writer/aggregate/schema
DB checks pass, plus typecheck/build, 16 migrations/no drift. No full composed
DB/publication, live service/Fuji/browser, deployment-role or process-grace test
was performed in this review. Everything remains inactive and unregistered.
