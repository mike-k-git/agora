# Inactive cast/withdraw client — #191

Later local [database authorization preparation](ballot-db-authorization.md)
composes this client with the publication/confirmation integration. The original
standalone `527bdfa` verification record is retained below; the #253 corrections
and their separate verification are recorded at the end.

Base: main `84bad66`, including merged #244/#213 ballot fixtures. Implements only
the internal HTTP client and synchronous action orchestration under the
[accepted Core qualifications](https://github.com/mike-k-git/agora/issues/213#issuecomment-6249442236).
No public route/DTO, BFF adapter, database authorizer, worker, outbox, schema,
signer registration, environment default or runtime activation is added.

## Components

- `vms-ballot-client.ts`: strict local input validation and **one HTTP send**.
  Cast/change uses POST with explicit `unit_id` and `yes`/`no`; withdrawal uses
  DELETE with the literal unit path and no request body (not `{}` or JSON null).
  It receives an already-issued user capability, not a service key/token.
- `ballot-action.ts`: an inactive wrapper requiring a trusted `authorize` callback
  and the existing close-bounded `VmsUserTokenSigner`. It validates and captures
  the requested identity/action before awaits, checks before each send and owns
  the only allowed automatic resend. The client and wrapper are not imported by
  normal application composition.

`authorize({ userId, motionId, unitId })` must check active account, that explicit
frozen-authorized unit, accepted confirmed OPEN, absence of stop/closing intent
and a fresh database-clock deadline under the reviewed lock order. It returns
the immutable stored `closesAt` only after releasing its transaction/locks.
Expected refusal uses the closed `BallotActionRefusedError` reasons. Unexpected
failures become sanitized operator failures, never a network retry.

The future route must derive `userId` from the authenticated principal, not an
untrusted browser field or panel selection. Admin standing alone grants nothing;
separate frozen resident rights are not erased by choosing an admin panel.
Pending invitations do not establish frozen authorization. These are required
adapter semantics, **not an implemented DB authorization proof in this slice**.
The older #191 authorization preparation must be reconciled with #210's first
confirmation/stop evidence before any activation; status alone is insufficient.

## Outcomes and ordering

| Observation | Internal handling |
| --- | --- |
| Cast 200/201 | Validate exact motion/unit/choice and strict 32-byte lowercase hex salt/leaf; return only that ephemeral receipt. 200 remains a no-op, not a new event. |
| Withdraw 204 | Accept only zero response bytes. No receipt or ballot is manufactured. |
| 401 `invalid_token` | The transport returns `fresh-token`. The wrapper repeats every authorization/deadline check and signs once more for the same user/motion/unit/action. A second 401 stops; no third send. |
| 401 Unauthorized, 404, 422 | Terminal operator handling; no automatic resend or raw provider text. Invalid browser input belongs to a separate pre-upstream 400 boundary. |
| 403, either detail | Terminal with one account/authority recheck, no new signature/send. Only `access_refused` explains lost access and becomes a safe refusal. Every other recheck result, including close/cancellation, clock/DB/configuration failure or unchanged authority, retains `operator http_403`: VMS checks authority before its motion lock/deadline. Do not disclose which unit-specific detail VMS returned or block the entire motion. |
| 409 `motion is not open` | `rejected`; future caller must refresh/reconcile lifecycle through #214. Do not replay or reopen. |
| 503 `lock is not available` | `retry` means **explicit voter resubmission** with fresh checks. No queued/background retry. |
| Other 5xx, including undocumented/malformed/non-JSON 503 | `unknown`; VMS may have committed before losing the acknowledgement or failing its post-commit refresh. Never confirm, infer no write, or automatically resend. Only the exact documented lock-503 body is retryable. |
| Timeout, disconnect, response-body loss, malformed/mismatched success | `unknown`; never confirm or automatically replay the action. |
| Other malformed/undocumented replies | Conservative operator/unknown handling, no automatic resend. Operator classification alone does not prove that no write occurred. |

The wrapper will not adopt a replaced deadline on retry. It preserves the signer's
conservative fractional-second cutoff and checks the issued capability's effective
expiry again after signing, including a scheduling pause with a short-lived token.
No deadline is extended. A token minted in the final 30 seconds may have `exp < iat`
under the already accepted VMS leeway; this client changes none of that policy.

The permitted fresh-token resend is a later operation under VMS's latest-unit
ballot rule. It does not preserve the first send's ordering against a co-owner.
Even a known no-write lock refusal cannot safely be delayed/replayed unattended:
another authorized co-owner may have acted since. Transport ambiguity is not a
rejection, a read operation or permission to guess the current choice.

## Transport and privacy

One abort/deadline budget covers headers and the entire bounded response read.
Explicit promise races also bound injected transports that ignore abort; late
responses and readers are cancelled without waiting for uncooperative cleanup.
Responses are capped at 16 KiB; credentials are omitted, cache is disabled and
redirects are errors, not followed with the capability.

### Required activation timeout floor

VMS sets a 3-second `lock_timeout` per lock acquisition and locks every roster
row belonging to the voter before the motion row (`vms/API.md`, lock policy;
`vms/app/queries.py`, voter/motion lock order). For `R` voter roster rows across
the motion, the request budget must exceed the **minimum floor of
`3_000 * (R + 1)` ms**, plus an explicit network/processing/response-read margin.
Count all rows VMS locks for that voter, not just the selected unit. For example,
one row requires more than 6 seconds plus margin; two require more than 9 seconds.
These are lower bounds, not worst-case row or route durations. Pool acquisition
precedes the locks; a queued row lock can require both a tuple-lock acquisition
and a wait for the holder's transaction, each subject to `lock_timeout`. A lock
503 can therefore arrive after the arithmetic floor. Activation contention tests
must establish the additional margin, including pool, network, processing and
response-read time; these examples do not establish an adequate deployed budget.
Choose a trusted supported upper bound for `R` when configuring a shared client;
do not use a browser-supplied count or silently shorten the floor.

The inactive low-level client still permits short injected test deadlines; these
are not production defaults or activation-safe settings. Before activation, the
composition must establish the bound, configure/enforce this floor with a measured
margin, and prove it under contention with VMS. Too short a timeout can hide a
known-no-write lock 503 behind `unknown`. If the original close/token deadline
leaves less time, do not extend it or automatically replay; ambiguity remains
`unknown`. No runtime timeout default or composition is introduced here.

No component logs, persists or queues the choice, salt, leaf, receipt or token.
Errors contain closed local codes, never remote details, raw exceptions or input.
Receipts return only to the internal authorized caller and describe this operation;
they are not proof of the latest unit state after another co-owner acts. There is
no admin/foreign-unit ballot read, Core ballot copy or synthesized `myVote`.
Public privacy/no-store/error mapping still needs its own route/BFF acceptance.

## Acceptance and remaining gates

`tests/api/vms-ballot-client.test.ts` reads all 12 cast + 10 withdrawal case files
directly. Literal request/response identities are retained; only documented salt/
leaf matchers become deterministic valid test values. As with existing OPEN
consumer tests, provider invalid-body/auth setups do not make Core emit invalid
requests: canonical valid input is sent while the literal error response is tested.
Local malformed input is separately rejected before any send.

`tests/api/ballot-action.test.ts` consumes the actual user template and signer,
tests full recheck/sign ordering, bounded retry, lost authority, original deadline,
final-window behavior, short-token expiry, explicit identities and no ambiguous
replay. Authorizer stubs test orchestration, not database locks or eligibility.
Local HTTP tests cover header/body stalls, disconnect and redirect refusal.

Before runtime: implement/review the actual Core authorizer and accepted-confirmation
composition, #214 reads/lifecycle reconciliation, explicit public Core/BFF shapes,
unknown-outcome UX, no-store/privacy/role-context checks, provider/consumer composition
and real browser cast/change/withdraw flows. Keep existing auth and synthetic
accounts; no OAuth/enhanced-login dependency is introduced. This candidate is not
completion of #191 and is not permission to activate voting.

## Local verification

Against main `84bad6610792a4c6fbbf3938bdf73c669bca5e15`, using a disposable
Node 24.18.0 / pnpm 10.14.0 runner and PostgreSQL 18.6:

- `pnpm typecheck`: source and test TypeScript checks passed.
- `pnpm test`: **258/258** API/unit tests, including 44 new ballot tests and all
  22 merged cast/withdraw fixtures; no skips.
- `pnpm test:db`: **155/155** existing database regressions; no skips. These do
  not establish a new ballot authorizer or combined #159/#233/#210 acceptance.
- All 12 baseline migrations deployed; build, Prisma validation and schema/database
  no-drift checks passed. No migration or schema was added here.
- Three disposable-copy negative controls failed at the intended assertions:
  removed receipt identity checks, allowed third fresh-token send, and automatic
  lock-503 replay. Tracked source was never mutated by these controls.
- Final source review tightened zero-byte withdrawal validation to count actual
  bytes (including a BOM-only body), and handled a synchronous transport throw
  before deadline-race attachment. The full checks above were rerun successfully.

Prisma emitted libssl-detection warnings in the slim runner; all generation and
database commands nevertheless passed. Dependencies, generated client and build
output were confined to disposable tmpfs, not the worktree. Hosted smoke remains
disabled; no live VMS, BFF/browser, deployed activation or DB ballot-authorization
acceptance is claimed.

## #253 review corrections — 24 October 2026

Addresses [Mikhail's review of `f530127`](https://github.com/mike-k-git/agora/pull/253#pullrequestreview-5637991057)
in Core-owned code only. Non-lock server failures now remain `unknown`, and only
an explicit lost-access recheck explains 403. The activation timeout floor above
is documented, not a new runtime configuration or claimed contention acceptance.
The existing 22 shared fixture classes and single fresh-token resend are unchanged.

Native macOS / Node 24.18.0 / pnpm 10.14.0 verification in a disposable copy:

- Focused client/action tests: **48/48**, no skips, including all 22 shared cases.
- Full API/unit suite: **289/289**, no skips.
- Typecheck (including static migration parity), build and Prisma validation pass.
- Four independent disposable-copy controls fail at the intended assertions:
  server errors changed back to operator; malformed 503 changed to operator;
  undocumented 503 made retryable; every 403 recheck failure treated as explaining
  the refusal. Each mutation was restored; tracked source was never mutated.
- Initial new withdrawal regression passed a cast-only `choice` field and was
  correctly rejected by strict input validation. Correcting the test input yielded
  the successful focused/full reruns above.

Docker was unavailable. No database/migration/no-drift rerun, live-VMS contention,
provider, BFF/browser, hosted-CI or deployment checks ran for this correction.
Previous database counts are historical evidence, not a run of these changes.
No schema, shared fixture, authentication policy, public route, worker, signer
registration or runtime activation changes. Hosted smoke remains disabled.

### Subsequent Docker/PostgreSQL rerun at `29389ba`

After Docker became available, the exact correction head was rerun locally using
the repository `Dockerfile.tools` (Node 24.18.0 / pnpm 10.14.0, Alpine 3.24) and
PostgreSQL 18.6 on an isolated Docker network with tmpfs database storage, no host
ports and synthetic credentials. All 261 tracked backend/fixture/workspace-input
files in the image matched the read-only source worktree byte-for-byte.

- Focused client/action + DB authorization: **74/74** (48 API/unit + 26 DB).
- Full API/unit suite: **289/289**.
- Normal DB suite: **281/281**; isolated publication-root DB suite: **281/281**.
  Historical migration probes still use their explicitly named older baselines.
- Parsed all four result summaries: zero failures, cancellations, skips or TODOs;
  the full runner exited 0.
- All **14/14** migrations successfully recorded on the fresh root database.
- Typecheck/static migration parity, build and Prisma validation pass. Schema/DB
  drift checks before and after the suites both report no difference.

This supplements the native checks, rather than claiming their earlier missing
DB runs occurred then. Disposable containers/network and the dedicated tools and
PostgreSQL image tags are removed after recording the results. No live VMS lock-
contention, provider, BFF/browser, hosted-CI or deployment acceptance is claimed;
the documented activation timeout bound/margin still needs runtime enforcement
and contention acceptance. No routes, workers or signers were activated.
