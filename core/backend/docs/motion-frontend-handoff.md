# Frontend handoff: draft/edit/read/page and publication

23 October 2026 — #157/#159 and #168/#169/#233. The request/metadata/replay/error
and per-membership notice boundaries have frontend acceptance; **actual BFF mapping,
screens and flow acceptance remain outstanding**. This checklist does not request
route registration or voting activation. The local migration-preparation stack is
reconciled with main `2dcc204`; see `motion-publication-migration.md` for current
scope. #235 redirect/test acceptance is unrelated to this contract.

## 1. Boundary to accept or change

All paths below are Core paths used by the server-side BFF, not browser capability
or VMS endpoints. Use existing Core bearer/active-account authentication and
synthetic accounts. Normal `buildApp`/`index.ts` still register none of these routes.

| Operation | Request | Success |
| --- | --- | --- |
| Create draft | `POST /motions`, complete ordinary draft below | 201 common metadata, status DRAFT |
| Partial save | `PATCH /motions/:motionId`, nonempty subset of editable fields | 200 common metadata |
| Read | `GET /motions/:motionId` | 200 common metadata |
| Scoped page | `GET /motions?organizationId=<uuid>&scope=drafts\|active\|past&limit=50&cursor=<opaque>`; omit cursor for first page | 200 `{ items, nextCursor }`; null cursor at end |
| Publish saved draft | `POST /motions/:motionId/publish`, JSON **`{}`** | 200 common metadata, status PUBLISHED |

Complete draft fields: `organizationId`, `title`, `description`, `voteType`
(`OWNER_VOTING` or `TENANT_VOTING`), `quorumThreshold`, `passingThreshold`,
`opensAt`, `closesAt`. PATCH accepts the same fields **except organisation**, and
requires at least one field. Nulls and unknown fields are rejected. IDs, actor,
status, revision/If-Match, publication time, attachments, amendments and profiles
are not editable fields. Create does not publish; save and publish are separate
operations. There is no create-and-publish flag or idempotency-key contract.

### Common metadata and BFF mapping

The exact DTO is shared by create/save/detail/page items/publish:

```text
id, organizationId, title, description, status, voteType,
quorumThreshold, passingThreshold, opensAt, closesAt,
createdAt, updatedAt, publishedAt
```

- Map presentation `orgId`/`motionType` to Core `organizationId`/`voteType`.
- Thresholds are canonical four-decimal ratio **strings**, not percentages or
  floats: UI 50% -> `"0.5000"`. Passing is >0 through 1; quorum is 0 through 1.
  The legacy decision is YES >= threshold * (YES + NO), after quorum: 50% lets a
  tie pass. Do not label this "strict majority" or silently round extra precision.
- Dates use UTC ISO strings. The scheduled window is at least 30 minutes; exactly
  30 passes, 29:59.999 fails. No opening-delay extension or minimum reading delay.
  Old short-window rows remain readable; new saves/publish validate the full draft.
- `publishedAt` is nullable and journal-derived, never guessed from `updatedAt` or
  status. Legacy publication can have unknown publication time or unknown fanout.
- This DTO is **not** the current rich frontend MotionSummary/MotionDetail. It has
  no vote/eligibility/turnout/result/receipt fields. Do not fill absent live fields
  with mock votes, false eligibility, zero counts or fabricated result data.

### Editor, pagination and lifecycle

- DRAFT-only partial save merges against locked persisted state. Overlapping
  saves are last-successful-write-wins, not stale-edit rejection; disjoint changes
  survive. `updatedAt` is metadata, not a revision token. Same-value saves preserve
  it. A non-creator current admin may edit an ordinary draft.
- Page order is UUID ascending, not chronological. Default limit 50, maximum 100.
  Consume the page envelope, not a truncated array. Cursor is opaque navigation
  bound to actor/organisation/scope; changing context requires a new first page.
  It grants no authority and is not a snapshot. Concurrent inserts/transitions
  can change the set; refresh/restart when a current view is needed.
- `drafts`: DRAFT/legacy IN_PROGRESS, admin-only. `active`: PUBLISHED/OPEN/
  SEAL_IN_PROGRESS/SEAL_FAILED. `past`: CLOSED_YES/CLOSED_NO/CANCELLED_NO_QUORUM/
  CANCELLED_BY_ADMIN. List requires explicit organisation; do not silently pick
  the first organisation or combine unauthorised buildings.
- PUBLISHED is reading, not confirmed voting. Reads never prepare/open a motion.
  Closing/SEAL_FAILED is not renewed voting/admin re-seal authority. Ballot/withdraw,
  results and receipt adapters remain separately gated (#191/#192/#193).

### Publish, errors and ambiguous delivery

- A successful new publication atomically stores its journal and per-eligible-
  membership notices. It does not freeze a roster or enqueue OPEN. Notice list/read/
  push is later #194/#201, not a claim that a frontend notification was delivered.
- An authorised PUBLISHED motion with one new format-1 completion returns unchanged
  200, even for an empty audience or after opening time. No notices are regenerated.
- Advanced lifecycle states and legacy publication with unknown fanout return 409.
  Refresh/read current metadata; do not create another motion or rebuild notices.
- `Cache-Control: no-store`; errors use sanitised `{ detail }`. 400 is invalid
  input/window/cursor; 401 authentication; 404 missing/inaccessible/non-admin;
  authorised unsupported edit/publication is 409; bounded mutation contention is
  503. Unexpected storage failures are sanitised 500, not exposed DB diagnostics.
  Do not turn 404 into an organisation/motion existence oracle or parse messages
  as a hidden state/reason enum. A 409 alone does not prove publication succeeded.
- After a lost save/publish response, retain the known motion ID, read its state,
  and show an honest unresolved outcome if read-back fails. Do not auto-replay a
  stale full form, duplicate the draft or assume a timeout means rollback. A 503
  is a retryable refusal; a transport timeout is not that proof.
- If create loses its response **before the ID is known**, there is no dedupe key
  or exact read-back-by-ID promise. Show uncertainty; refreshing the scoped list
  can help the user inspect, but matching a title is not unique identity or proof
  of success. If transparent create retry is required, flag it as a contract gap
  rather than inventing idempotence or silently sending another POST.

## 2. Consumer evidence to retain

Please supply BFF mapping tests and, once an explicitly isolated synthetic test
composition is agreed, browser/flow evidence for these cases. Core's existing
domain/HTTP/DB tests are evidence for Core, not for the BFF or screens.

| Case | Required observation |
| --- | --- |
| F1 Create/read | Named organisation + 50% ratios + future UTC exact-30-minute window -> one DRAFT, saved ID survives read; no publish/OPEN implied. |
| F2 Partial/no-op save | Title-only PATCH preserves schedule/ratios; same-value save preserves updatedAt; unsupported fields and 29:59.999 merged window show 400 without optimistic success. |
| F3 Concurrent editor | Overlap uses the last successful save; disjoint edits survive. No unsupported stale-form/If-Match guarantee is shown. |
| F4 Scoped pagination | Seed more than one page, visit every continuation and end at null; changing organisation/scope/account restarts; no lost rows from array truncation or assumed chronological order. |
| F5 Metadata compatibility | Create/save/read/page/publish consume the same DTO; nullable publishedAt stays null; absent vote/result/eligibility fields stay unavailable, not mocked. |
| F6 Privacy/authority | Resident cannot read preparation; foreign/missing/non-admin mutation gives indistinguishable 404; ended/future tenure grants no access, and erased/stale account loses authority. |
| F7 Publish | Strict `{}` on a saved valid DRAFT -> PUBLISHED with journal-derived publishedAt; editing then returns 409 and the saved content is unchanged. No OPEN/roster or sent-notification UI is invented. |
| F8 Publish replay | New format-1 PUBLISHED returns unchanged 200 with the same timestamp, including empty audience; advanced lifecycle and unknown-fanout legacy publication return 409 and are read back. |
| F9 Ambiguous save/publish | Drop the response after commit and separately before commit; retain ID and reconcile by read. A failed read remains uncertain; neither case blindly replays or duplicates. |
| F10 Ambiguous create | Lose the response before receiving ID; no automatic second POST or title-based claim of exact identification. |
| F11 Errors/deadline | Map 400/401/404/409/503/500 safely; transport loss remains distinct. No-store is preserved. PUBLISHED/closing/error status never enables ballot UI by itself. |

For isolated Core composition, see `tests/helpers/motion-catalog-app.ts` and
`tests/database/motion-publication-candidate.test.ts`. The latter registers the
publication plugin explicitly on a test app and applies candidate SQL only in a
generated database. These are not a new running-stack API: do not enable normal
routes, production migrations or a public test listener just to obtain acceptance.
If a BFF harness/listener is needed, agree its synthetic isolation and invocation
as a separate test-only adapter before use.

## 3. Core reference-flow evidence (not frontend acceptance)

`tests/database/motion-reference-flow.test.ts` now composes the real catalog and
publication HTTP plugins using Fastify injection, existing Argon2/password login
and bearer authentication, and a generated candidate-schema PostgreSQL database
per case. It starts no listener, worker or signer. The small reference consumer
in `tests/helpers/motion-reference-consumer.ts` is test-only, not a production
BFF adapter or a substitute for screens. Run after Prisma generation with:

```sh
pnpm exec tsx --test --test-concurrency=1 tests/database/motion-reference-flow.test.ts
```

Five retained tests cover F1/F2/F3/F4/F5/F7 and the ordinary replay part of F8;
F6/F11 are explicitly partial. They check complete DTO keys, preserved values,
no-op timestamps, disjoint saves/last-successful overlapping saves, every page
continuation, invalid reused-scope cursor and new-context first page, strict
publication, unchanged replay and no roster/OPEN artifact. Resident preparation
privacy and invalidated-account refusal use actual Core HTTP/auth checks.

F9/F10 use injected transport loss **before dispatch** and **after a completed
HTTP mutation**. Known-ID save/publish perform one read-back and remain classified
as uncertain, since current metadata does not prove attribution to that mutation.
Unknown-ID create sends no second POST/read-by-title; a failed read stays uncertain.
These are controlled in-process loss points, not TCP/BFF crash tests. Explicit
400/401/404/409/503/500 response handling in the reference consumer is synthetic;
it proves no replay, not every real HTTP error-production path. Existing domain/
HTTP cases separately exercise those server paths.

Still required from the frontend: actual UI percentage/date/field mapping,
screens/browser behavior, refresh/context ownership, all F6 tenure/foreign-unit
boundaries and F8 legacy/advanced/empty-audience flows, and user-visible error/
ambiguity handling. Existing Core tests for those remaining server cases do not
complete frontend acceptance. Do not relabel these five reference tests as full
F1–F11 coverage or a deployed draft/publish journey.

## 4. Specific owner response requested

Oleksandr: please reply on #159/#233 with:

1. **Contract accepted**, or a numbered incompatibility above with the expected
   alternative (particularly ratio/DTO/page shape, editor semantics and ambiguous
   create/save/publish behavior).
2. The frontend adapter PR/owner and which F1–F11 tests are retained there.
3. Which isolated acceptance composition is needed, then exact-head evidence for
   the completed mapping/flows. "Accepted contract, mapping not built/tested yet"
   is a useful explicit intermediate answer; it is not runtime flow acceptance.

Core will resolve named contract issues and support the isolated test boundary.
Silence, #235 approval, product agreement and Core unit/DB success are not frontend
acceptance. The earlier 22/10 Berlin objection window is not automatic approval.
Schema-owner approval, migration/deployment evidence and separate activation
remain required; #204 notice-retention/purge/restore controls gate real-user data.
