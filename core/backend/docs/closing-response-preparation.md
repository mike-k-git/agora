# Inactive closing response classification — #192

This is a pure response/parser preparation on main `1561650`, not a closing
worker/client or acceptance of #210 evidence/schema questions. Nothing imports
it in runtime composition. It sends no HTTP, signs no token and changes no DB,
route, environment, provider contract or result DTO.

`closing-response.ts` prepares a bodyless POST path and classifies fully read
responses. The eight **merged** #211/#229 CANCEL fixtures are loaded directly,
with strict case/request/body-omission validation and literal UUIDs. No altered
or consumer-owned CANCEL fixture substitutes for the provider artifacts.

SEAL vectors are separately labelled **consumer-owned**, from accepted #212
classes and current API source. #212 shared fixtures/provider review are still
pending: these tests are not that evidence. All documented SEAL 503s retry;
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
service signing/client integration, #212 shared fixture consumer tests, durable
first-confirmation/admission and audited cancellation fences, older-OPEN safety,
close discovery/leases/outbox completion, genuine migration/rollback/race tests,
state/tally/receipt/privacy consumers and cross-service deployment acceptance.
The future HTTP client must not replace an interrupted body read with a fabricated
empty 204. Transport failures remain ambiguous; this parser never schedules or
automatically replays anything. #191 ballot preparation remains postponed for
its own provider prerequisites; no ballot PR or signer registration is added.

Run after generating Prisma: `pnpm exec tsx --test tests/api/closing-response.test.ts`.

Verification (21 October, Node 24.18.0): both TypeScript checks, all 225 API/unit
tests (11 new parser cases, no skips), build and Prisma validation pass. No DB,
browser/BFF, live VMS/chain or deployment test was run for this pure-parser slice.
The complete existing OPEN/erasure consumer suites still pass; their shared files
are unchanged. These checks do not implement #210's E1–E18 recovery matrix.
