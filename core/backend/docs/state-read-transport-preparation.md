# Inactive authenticated state-read transport — #214 / #192

25 October 2026. Based on local `357b6b3` state parser/requirement planner, itself
on main `ab61e8f` with merged #254 state fixtures. Accepted read interpretation:
[#214 Core qualifications](https://github.com/mike-k-git/agora/issues/214#issuecomment-6251047389).
This implements an internal read client, not durable reconciliation or closing.
No public API, route, worker, signer registration, auth-profile change, migration,
shared fixture or VMS edit. Existing auth and synthetic accounts are unchanged.

## Boundary

`createVmsStateClient` requires a trusted deployment URL, P-256 service private
key and explicit total timeout. `read` takes only the trusted motion UUID, sends
one bodyless GET `/motions/{id}` and signs the unchanged service-token template
(`ES256`, `voting-service+jwt`, `iss/sub=core`, `aud=open-seal`, `exp=now+240s`).
No user/cookie credentials, body or content type; cache disabled; redirects
refused. There is **no automatic retry**, including `401 invalid_token`.

Constructor URL/key/budget failures use fixed messages, never URL/key/parser
diagnostics. Time/target/signing failures produce closed internal operator codes
without a send. The budget is a positive integer shorter than the 240-second
credential; there is no production timeout default or provider latency guarantee.
The token is rechecked after asynchronous signing. A monotonic deadline covers
signing, headers and the entire body, including transports that ignore abort.
Late headers and readers are cancelled without waiting for uncooperative cleanup.
Successful bodies are limited to 16 KiB across chunks and decoded as strict UTF-8.

The existing parser validates exact motion identity, exact fields/status vocabulary,
hash encoding and null/boolean chain observations. Only `observed` means a parsed
response. Authentication, unknown-motion and every 5xx are operator outcomes
without waiting for an error body. Transport, timeout, malformed/oversized body
or signing failure produces no state and no invented chain observation; raw
response/exception/token content is never returned or logged. An unavailable read
does not establish the provider state or quiescence of an older OPEN attempt.

## What remains before runtime

The caller still must authorize its own public caller, select trusted deployment
configuration, avoid holding DB locks during HTTP, and fence/recheck all later
DB writes or sends against command generation, native post-lock DB time, first
confirmation and stop/older-OPEN evidence. An observation can already be stale.
No state read authorizes OPEN, CANCEL or SEAL; `sealed` is not a verified result;
`on_chain=true` is not commitment verification. Durable close enqueue, guarded
CANCEL sending, SEAL evidence/tally/receipt validation and atomic finalization
are not supplied by this client. See `state-reconciliation-preparation.md`.

Independent Core implementation review, cross-service acceptance and BFF/browser
privacy/flow acceptance remain gates. Real users, deployment and runtime activation
are not authorized. Hosted smoke remains disabled. Provider/shared-contract or
frontend changes require their owners; new profile/handover proposals are tracked
separately as #261/#260, not implemented incidentally here.

## Verification

Tests directly consume the ten real merged state fixtures through the authenticated
client and verify the exact service template with the generated synthetic public
key. Invalid-auth fixture setup remains provider-owned: Core sends valid credentials
and tests terminal classification, never intentionally emits invalid credentials.
Local HTTP checks cover zero request bytes, prefix/path, redirect refusal and
stalled headers/body. Injected transports exercise late headers, ignored abort,
failed/stalled streams, byte limits and fixed error outcomes.

Repository tools image, Node 24.18.0 / pnpm 10.14.0:

- **32/32 focused** (18 transport + 14 existing parser/planner) and **246/246 full
  API/unit tests**, no skips/failures. Full suite rerun after tightening the complete
  oversized-JSON regression; source/test types, build and Prisma validation pass.
- Seven independent disposable-container controls fail at their intended assertions:
  lost motion binding, redirects followed, wrong service-token type, GET body added,
  response byte limit removed, expired credential sent and upstream status ignored.
- Tests include actual local HTTP plus injected uncooperative transport/stream
  seams. They do not call live VMS or a chain. Tested source/tests match the retained
  files; dependency/generated/build/control artifacts stay outside source worktrees.

No DB/schema/migration/drift, live VMS/chain, BFF/browser, hosted-CI or deployment
checks ran for this transport-only update. No schema or DB code changed. These
results are separate from the publication/ballot stack and closing-consumer branch,
not acceptance of their composition. No production defaults/activation are added.
