# Inactive tally-to-result flow

2 November 2026 — #295 / #132. The inactive composition landed in #295 as
`7869fef`; no runtime importer was added. Author evidence at approved `e61a29c`
was 613 API + 59 focused DB checks, typecheck/build, fresh 16 migrations/no drift.
Eduardo independently reported 613 API + 494 full DB checks and fresh migrations/
no drift at that head. The actual-main merge candidate passed 614 API/typecheck/
build; its tree matched the merge. These are separate runs, not additive totals.
The earlier 79 focused DB checks belong to `5c8acf9`, not the final owner
composition. No live provider/browser/Fuji acceptance is claimed.

`createDecisionResultFlow` composes the existing `37c6cd7` tally transport
(source unchanged) with the actual capability-owning result writer. Trusted
internal configuration supplies separate VMS service credentials and chain proof
settings. No injected `verified: true` adapter or public input selects authority.

Each explicit `runOnce(motionId)`:

1. Captures locked frozen evidence through the writer. Invalid/missing evidence
   or already-finalized results return before any tally request.
2. Uses the captured motion ID and number of distinct frozen units for one
   service-authenticated GET. No DB transaction spans HTTP.
3. Verifies a parsed tally against that exact capture using the actual verifier.
   Parsed metadata alone never means a result. No DB transaction spans RPC.
4. Commits through the writer, rechecking current fences and atomically storing
   the aggregate, terminal state and journal. Exact concurrent replay is read-only.

Rejected/operator/pending/unavailable observations return without creating a
result. There is no automatic HTTP retry or SEAL/CANCEL authority. SQL failures
propagate and are not relabelled as network failures. A caller may explicitly
run another read later under an independently reviewed scheduling policy; this
module selects no backoff, timer, batch, discovery, worker or deployment budget.
It returns no tally body, vote material, credential or capability handle.

## Review and checks

Combined DB checks use real PostgreSQL, service JWT signing/verification, the
real client/parser/verifier/writer, injected tally responses and synthetic chain
RPC. They cover no locks across HTTP, exact GET/auth shape, successful atomic
finalization and no extra read after finalization; 401/409/500 suppression; valid
syntax with tampered proof; stop intent arriving during HTTP; rollback on journal
failure; concurrent complete reads; and pending Fuji proof without persistence.
Existing transport checks cover actual provider fixtures, real loopback HTTP,
deadlines, redirects, malformed/oversized data and cleanup.

573 API tests, typecheck/build, fresh 16 migrations/no drift and 67 focused
writer/aggregate/schema DB checks pass, without failures/skips/cancellations.
Treating a parsed tally as stored in a disposable control fails the proof test.
The initial no-import test was narrowed to permit this explicit inactive module;
other source files still cannot import the client or flow, preserving the
runtime boundary. An intermediate schema check ran before migrations after that
earlier guard failure; the final complete command applies migrations first.

No new production-code defect was found in this review. This is not full
composed DB/publication, live VMS/Fuji, browser, deployment-role or crash
acceptance. Parent approvals and finality/runtime configuration remain gates.
The governance routine now owns this explicit result pass. App-owned startup/
shutdown wiring, accepted settings and scoped public DTOs remain separate gates.

## Governance shutdown composition

The flow now accepts an optional cooperative AbortSignal from the inactive scheduled-result service. It checks stop before capture and between network/proof/commit stages. This only denies further work; it cannot grant verification authority. Already-admitted DB commits retain their actual outcome. See `governance-routine.md` for scheduling and drain semantics.
