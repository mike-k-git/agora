# Inactive closing response classification — #192

Updated 27 October 2026 on main `1373e88`, including merged #269, composing the
unchanged #238 classifier `1a4312b` with actual provider fixtures. This is pure response preparation, not a closing
worker/client or acceptance of #210 evidence/schema questions. Nothing imports
it in runtime composition. It sends no HTTP, signs no token and changes no DB,
route, environment, provider contract or result DTO.

`closing-response.ts` prepares a bodyless POST path and classifies fully read
responses. The eight **merged** #211/#229 CANCEL fixtures are loaded directly,
with strict case/request/body-omission validation and literal UUIDs. No altered
or consumer-owned CANCEL fixture substitutes for the provider artifacts.

All **17 actual merged SEAL cases**, including #269, are required directly, alongside all eight
CANCEL cases. Exact filename inventories, strict metadata, method/path/status and
body omission are checked; no cases are copied or synthesized. Only the documented
nondeterministic transaction-hash matcher is materialized. Additional malformed
response regressions supplement the real cases, not replace them. This is Core
consumer evidence, not a new provider execution. All documented SEAL 503s retry;
motion-not-open reconciles; unknown/malformed success, missing roster anchor,
integrity 409s, 401/404 and all 500s stop for operator review. Status classification
precedes parsing, including plain-text, empty and malformed 500s. No raw error
detail is returned or logged. Unknown response details fail closed.

Success means CANCEL acknowledgement or SEAL anchor receipt **only**. SEAL
success does not provide an outcome, matching tally, signature validation,
leaf_count, result download or authority to mark a Core motion terminal. Reads
and tally validation remain #214/#231 prerequisites. No generic state observation
or parser class proves that old OPEN senders are quiescent.

Still required before any runtime use: HTTP deadline/body-read/redirect tests,
service signing/client integration, durable
first-confirmation/admission and audited cancellation fences, older-OPEN safety,
close discovery/leases/outbox completion, genuine migration/rollback/race tests,
state/tally/receipt/privacy consumers and cross-service deployment acceptance.
The future HTTP client must not replace an interrupted body read with a fabricated
empty 204. Transport failures remain ambiguous; this parser never schedules or
automatically replays anything. #191's separately published inactive ballot
preparation is not composed here; no signer registration is added.

## Merged #256 / #269 amendment

Core agreed the additive `500 ballot_weight_disagrees` / operator shape on
[#256](https://github.com/mike-k-git/agora/issues/256#issuecomment-6391116246).
Independent review approved the actual provider amendment in
[#269](https://github.com/mike-k-git/agora/pull/269) at
`8cb5cb2919df9d439775cf568ea938b642f7287d`. The strict inventory now requires its
real `500-ballot-weight-disagrees.json`; the test pins its literal status/body,
operator class and sanitized `http_500` result. The classifier is unchanged:
every SEAL 500 remains an operator stop, never automatic retry or cancellation.

#269 merged as main `1373e88` on 26 October. This branch is now based on that real
provider set; no overlay, copied case or weakened inventory is needed. The strict
inventory intentionally fails if any case disappears. Every real SEAL error pins
its exact sanitized diagnostic as well as its class, so an integrity-key typo
cannot silently fall back to generic operator handling. This remains consumer
evidence, not new provider execution. No API, preimage, grant, schema, lifecycle
or runtime change is made here.

Run after generating Prisma: `pnpm exec tsx --test tests/api/closing-response.test.ts`.

Historical verification (21 October, Node 24.18.0): both TypeScript checks, all 225 API/unit
tests (11 new parser cases, no skips), build and Prisma validation pass. No DB,
browser/BFF, live VMS/chain or deployment test was run for this pure-parser slice.
The complete existing OPEN/erasure consumer suites still pass; their shared files
are unchanged. These checks do not implement #210's E1–E18 recovery matrix.

## Direct-fixture verification — 25 October 2026

Repository tools image, Node 24.18.0 / pnpm 10.14.0: **27/27 focused** and
**241/241 full API/unit tests**, no skips/failures. Source/test types, build and
Prisma validation pass. Four independent disposable-container classifier controls
fail at their intended assertions: softened SEAL lifecycle 409, lost funding 503
retry, 500 changed to retry, fabricated outcome on anchor receipt. Deleting a real
SEAL case separately fails the strict inventory assertion. Tested classifier/tests
match the retained source; no behavior in the classifier changed from #238.

No DB/schema/migration/drift, live VMS/chain, BFF/browser, hosted-CI or deployment
checks ran for this pure-consumer update. All shared/provider files remain
unchanged. The branch composes #238 on current main without modifying the
published PR; independent review/rebase and publication remain separate steps.

## Amendment adoption verification — 26 October 2026

Native Node 24.18.0 / pnpm 10.14.0, disposable copy of this Core follow-up with
only #269's exact provider fixture overlaid: **28/28 focused**, **242/242 API/unit**,
zero failures, cancellations or skips. Prisma generation, source/test types,
build and Prisma validation pass. Without the overlay, the strict inventory fails
on the missing real fixture as intended. The classifier implementation remains
byte-identical to published #262; only Core tests/docs change. The provider fixture
is not committed here. No DB, live provider/chain, browser/BFF, hosted-CI or
deployment checks ran, and no runtime gate was activated.

## Merged-tree verification — 27 October 2026

Rebased onto actual main `1373e88`: all 17 SEAL and 8 CANCEL cases are present
without overlays. Native Node 24.18.0 / pnpm 10.14.0: **28/28 focused**, **242/242
API/unit**, zero failures, cancellations or skips; source/test types, build and
Prisma generation/validation pass. Exact-code assertions cover every real SEAL
error. A disposable control misspelled all four integrity keys and failed at all
four intended diagnostic assertions; restored source passes the final focused run.
Classifier source is byte-identical to prior #262. No shared fixture, executable
behavior, DB/schema/migration, provider/chain, browser, hosted-CI or runtime change.
