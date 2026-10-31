# Inactive one-send SEAL transport — #192 / #212

27 October 2026. Rebased on #262's 17-case adoption on main `1373e88`, including its unchanged closing-response
classifier and real provider fixture consumers, **not** the publication/ballot/
close-enqueue stack. Core-only implementation under `core/backend/**`. No DB,
outbox, migration/schema, shared fixture, VMS, frontend or infrastructure change.

Accepted wire/classification boundaries are `vms/API.md`, the actual
`contracts/vms/0.5.0/motions-seal/` set and `tokens/service.json`. The internal
prepare/send split follows the proposal in draft #265 `825374b`; it remains an
implementation choice for independent review, not approval of the full sender
design, persistence representation or deployment timing profile. #265 is based
on #264 and is not composed into this branch.

## Local preparation versus possible dispatch

`createVmsSealClient` captures trusted deployment URL, P-256 service key, explicit
timeout and optional test clock/transport. Constructor errors use fixed messages,
not raw URL/key/crypto exceptions. No production default is added. Timeout must
be a positive integer below the existing 240-second credential lifetime; this
is an internal guard, not a provider-latency bound or activation-safe profile.

`prepare(motionId)` validates/captures the UUID, signs the unchanged ES256 service
template (`voting-service+jwt`, `iss/sub=core`, `aud=open-seal`, `exp=issuance+240s`)
and returns an **opaque frozen one-use handle** or `not-sent`. It sends no HTTP.
The handle has no enumerable token, key, URL or target; credential/context live
only in a client-private WeakMap. Forged, cloned, cross-client, reused or concurrently
resent handles cannot produce another request. This is local single-use control,
not VMS idempotency or authorization. Handles cannot be persisted/reconstituted;
restart/retry needs fresh preparation under future reviewed durable eligibility.

`send(handle)` consumes it synchronously before awaiting. It rechecks credential
expiry/backwards or invalid clocks and the original monotonic deadline, then enters
fetch at most once. Waiting between prepare/send consumes the **same total budget**;
send never starts a fresh full timeout. Preparation/signing, headers and the whole
body are bounded, including asynchronous signing or transports ignoring abort.
Synchronous JS work cannot be preempted; post-work checks refuse an overdue send.

The future orchestrator must authorize/claim/recheck native DB lifecycle/lease/
intent evidence and grant dispatch permission **between** prepare and send. It
must not hold a DB transaction over either signing or HTTP. It may elect not to
send a prepared request; preparation is not dispatch permission. This client does
not select or implement the local-disposition/hold/receipt persistence requested
on #192/#265, and does not make that composition safe by itself.

## Request, response and uncertainty

- One bodyless POST `/motions/{captured-id}/seal`, including a trusted base-path
  prefix. No JSON null/`{}`, content type, cookies, Core/user/erasure credentials,
  redirect following or caching. No automatic retry, including service invalid_token.
- Successful/retry/lifecycle responses are read as strict UTF-8 with a 16 KiB total
  streamed byte cap. This is a reviewed internal cap proposal, not a VMS schema
  limit. Ignore/cancel late headers/readers without awaiting uncooperative cleanup.
- Existing classifier is unchanged. Authentication/routing/non-503 5xx are handled
  by status before waiting for error bodies; documented 503/409 details and exact
  success shape use the accepted classifier. No raw provider details escape.
- Valid success becomes `anchor-receipt` with canonical lowercase hex hash, not
  persisted delivery or results. The SEAL body has no motion ID: request capture
  alone cannot independently verify the hash's motion/deployment/commitment.
  Future matched tally/integrity validation and fenced persistence remain required.
- Exact documented SEAL 503 becomes `documented-retry`, meaning only an observation
  for future durable policy. This client never resends; insufficient funds never
  dispatches CANCEL. SEAL 409 not-open becomes `reconcile-required`, not a state read
  or permission to reopen/retry blindly. Other accepted operator classes, malformed
  complete replies, invalid encoding/oversized bodies and undocumented responses
  remain `operator-required`, without proving absence of a remote effect.
- Once fetch is entered, synchronous rejection, timeout, failed/truncated stream or
  body loss is `transport-unknown`, **not** local no-send or rollback. A fully read
  malformed JSON body follows the classifier's operator path. Local target/clock/
  signing/pre-send refusal is `not-sent`; future persistence must distinguish it
  honestly from a provider response and actual dispatch history.
- No logger, persistence, state read, heartbeat, timer loop, scheduler/worker/route/
  signer registration, public DTO or configuration is added. A short injected test
  timeout is not a deployed recommendation. No ballot retry semantics are changed.

The shared 17-case inventory is required literally, including the actual #256
provider amendment reviewed and approved in [#269](https://github.com/mike-k-git/agora/pull/269)
at `8cb5cb2919df9d439775cf568ea938b642f7287d`. The test pins the new fixture's
literal `500 ballot_weight_disagrees` body and sanitized `operator-required` /
`http_500` result; the one-send/no-retry assertions still apply. No classifier or
transport implementation change is needed.

#269 merged as main `1373e88` on 26 October; this stack now consumes all 17 cases
from the real merged tree without an overlay. Every error case checks the exact
sanitized code as well as the class, including all integrity 409s, so a typo
cannot hide behind generic operator classification. The strict inventory still
fails on missing/extra cases; do not skip/synthesize provider cases. #255 tally
and receipt/finalization work remain separate; no fixture/preimage/API/auth change
is made here.

## Acceptance and verification

Tests require all 17 real SEAL cases directly through the client, strictly check
metadata/body omission and verify minted service claims/header with a generated
synthetic public key. Only the documented nondeterministic transaction-hash matcher
is materialized. Provider invalid-auth setup does not cause Core to intentionally
emit invalid credentials; these cases test terminal class handling.

Additional cases cover local no-send versus fetch-entry uncertainty; private one-use
handles including cloning/cross-client/concurrent reuse; stalled/failing signing;
deadline spent between prepare/send; expiry/clock/config refusal; complete oversized
JSON/chunked/invalid UTF-8; malformed hash/response shape; stalled error/header/body,
ignored abort/late headers, real local HTTP body/path/redirect and absent runtime
composition. These are consumer/local HTTP tests, not live VMS or durable delivery.

Historical verification before the #269 adoption (repository tools image,
Node 24.18.0 / pnpm 10.14.0):

- **59/59 focused** (32 transport + 27 unchanged classifier) and **273/273 full
  API/unit tests**, no failures/skips. Source/test types, build and Prisma validation
  pass. Full checks reran after adding final post-clock budget gates and the
  synchronous scheduling-pause regression; these counts belong to that final tree.
- Ten independent disposable-container controls fail at intended assertions:
  lost one-use consumption, wrong service credential type, redirect following,
  POST body added, byte cap removed, expired credential sent, missing final
  post-clock gate, restarted total send budget, unknown error softened to retry,
  and receipt promoted to an outcome. All mutations are restored; tracked source
  and the unchanged #262 classifier are not mutated by the controls.
- Final tested implementation/tests match retained files byte-for-byte. Real local
  HTTP tests and injected transport/clock/signing seams prove only this client
  boundary, not DB permission or provider behavior. Dependency/generated/build/
  control artifacts remain outside source worktrees and are removed after use.

No DB/schema/migration/drift,
live VMS/chain, BFF/browser, restricted-role, hosted-CI or deployment checks are
claimed. No sender storage/claims/leases or runtime activation is supplied. Existing
auth and synthetic accounts remain unchanged; real-user launch is not authorized.
Hosted smoke stays disabled. The transport candidate is published as draft
[#266](https://github.com/mike-k-git/agora/pull/266) and awaits independent review;
publication authorizes neither merge nor durable sender composition/activation.
[#265](https://github.com/mike-k-git/agora/pull/265) remains the detailed sender-design
proposal; [#267](https://github.com/mike-k-git/agora/pull/267) supplies integration
acceptance and the owner handoff, not another transport implementation.

## Amendment adoption verification — 26 October 2026

Native Node 24.18.0 / pnpm 10.14.0, disposable copy of the local #262/#266 follow-up
stack with only #269's exact provider fixture overlaid: **61/61 focused** and
**275/275 API/unit**, zero failures, cancellations or skips. Prisma generation,
source/test types, build and Prisma validation pass. Without the overlay, the
strict inventories reject the missing fixture. Both classifier and transport
implementations remain byte-identical to the published heads. Only Core tests/docs
change; the shared fixture is not committed. No DB, live provider/chain,
browser/BFF, hosted-CI or deployment checks ran; runtime gates remain inactive.

## Merged-tree verification — 27 October 2026

Rebased #262/#266 stack on actual main `1373e88`: **61/61 focused** and **275/275
API/unit**, zero failures, cancellations or skips; source/test types, build and
Prisma generation/validation pass (native Node 24.18.0 / pnpm 10.14.0). Actual
merged fixtures are read directly, with exact diagnostics checked for every error.
A disposable control misspelled all four integrity keys: four classifier and four
HTTP-client assertions failed as intended, despite unchanged operator class.
Source was restored byte-identically and the final 61-case focused run passed.
Classifier/client implementation unchanged; no DB/schema/migration, live provider,
chain/browser, hosted-CI, shared contract or runtime activation change.
