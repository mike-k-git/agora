# Motion metadata and publication application wiring

Historical wiring record from 3 November 2026. For current voting route
registration, see [voting application activation](voting-application-activation.md)
and the [result and receipt routes](motion-result-receipt-contract.md).

One Core continuation of the existing local wiring, reconciled
onto main `60a36ff` after #279. The frontend counterpart is merged #308; no new
frontend implementation or parallel adapter stack is needed. This branch is
local and awaiting review/publication, not a deployment.

## Behavior and ownership

`index.ts` constructs `createMotionServices` with the existing Prisma pool and
configured `CORE_LIFECYCLE_*` timeouts. It builds the existing catalog and
publication repositories/services without queries, timers, signers or VMS calls.
The application retains its existing pool, mail and shutdown ownership.

`buildApp` registers each existing plugin when its service is supplied. Isolated
callers can omit either service; normal startup supplies both. There is no new
schema, migration, DTO, environment switch or deployment configuration.

The accepted [metadata/publication contract](motion-frontend-handoff.md) is unchanged:

- `POST /motions` creates an ordinary DRAFT.
- `PATCH /motions/:motionId` partially edits an ordinary DRAFT.
- `GET /motions/:motionId` returns authorized metadata.
- `GET /motions` requires an organization and returns `{items,nextCursor}`.
- `POST /motions/:motionId/publish` accepts strict `{}` and atomically stores
  PUBLISHED, its journal evidence and eligible membership notices. Replay
  preserves the original publication.

Publication does not freeze a roster or enqueue OPEN. Ballot, manual seal,
cancellation, result/receipt and governance registration remain separate.
Existing authentication, authorization, erasure ordering, no-store responses,
four-decimal ratios, scheduling and bounded database writes are preserved.

## Regression coverage

The catalog helper passes its service through `buildApp` rather than registering
its plugin itself. The real-database reference flow uses the same service factory
as startup, real authentication and intact migrated database guards. It checks
all-route auth, exact OpenAPI operations, rejection of legacy frontend shapes,
absence of voting routes/side effects and configured lock bounds for both draft
editing and publication while a competing row lock remains held.

`motion-startup.test.ts` launches the actual `src/index.ts` process against a
fresh isolated migrated database. It signs in by password over HTTP, creates,
edits, publishes, replays and reads a scoped page, verifies no roster/command
was created and requires a clean SIGTERM exit. It registers no test plugins.
This protects the application-owner wiring separately from the helper composition.

## Current validation

On Node 24.18.0 / PostgreSQL 18.6, **641 API tests and 524 full database tests
pass**, with zero failures, skips or cancellations. The 22 focused catalog,
reference-flow and entry-point checks are a subset and pass again after controls.
Source/test type checks, production build, all 16 fresh migrations, schema
validation and deployed-schema no-drift pass using a non-superuser CREATEDB owner.

Three temporary controls omit the entry-point service wiring, configured catalog
timeouts and configured publication timeouts in turn. Each fails its intended
regression; original source is restored byte-for-byte. These controls change no
committed implementation. Older local totals belong to their earlier base and
are not reused or added to these results.

The unchanged main frontend was built and served using its standalone production
server, with `USE_MOCK_DATA=false`, against the compiled Core entry point. Chrome
completed real frontend password login, scoped list, ordinary OWNER draft creation,
editing, publication, explicit publication replay and list refresh. A resident
was refused the draft and could read the published metadata. Database checks
confirmed one journal/notice for that publication and zero rosters/commands.
Screenshots and the request/status evidence are in the delivery report.

This browser run uses synthetic accounts and direct localhost frontend/Core
servers. It does not cover nginx/WAF, Vault delivery, the full dev stack, every
F1–F11 fault case, live VMS, local-chain voting, Fuji or real-user deployment.
The separately requested showroom/voting/results route still returns its known
501 and displays unavailable. This is not a catalog/publication failure or a
claim of a clean console for the entire motion screen.

## Next handoff

Review and publish this single Core change against #308. Keep accepted contracts
and the canonical #132 queue; do not create another preparation dependency stack.
B07 result/receipt reads, scheduled governance and ballot activation still need
their own agreed composition and acceptance. #259's strict startup harness will
need an explicit motion-service constructor stub when that unmerged change is
composed; this branch does not rewrite or publish #259.
