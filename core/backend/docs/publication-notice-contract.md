# Publication notice candidate — #194 / #168

Contract reconciliation, 8 November 2026. Core-only candidate, not a registered
application API or browser acceptance. References: #169 frontend review
(pullrequestreview-5616370630), #168 and #194.

## Existing agreement and current consumer

The #169 agreement accepts stored per-eligible-membership notices, one displayed
item per stored row with unit context, and independent per-row read state.
Administrator standing alone grants no notice access. Publication fanout is not
the opening roster. Existing erasure retention and publication evidence stay intact.

The current BFF GET proxies a bare array from `/notifications`. Its POST proxies
`{notificationId}` to `/notifications/read`, with null meaning mark all; the page
expects a replacement array. The mock DTO supplies presentation fields and an
organization reference, but no membership or unit identity. The same review calls
these provisional and explicitly requires final DTO/paging/read agreement before
public activation. They are not a settled Core contract.

## Candidate interface

`GET /notifications?cursor=<opaque-value>`: Core bearer auth, no body or other
query fields. Returns `{items, nextCursor}`, at most 50 items, newest publication
time first and descending UUID as tie-breaker. The versioned, canonical base64url
cursor binds the actor and exact microsecond timestamp/UUID position. It is only
navigation, never authority or a snapshot. It is encoded, not encrypted, includes
the caller context, and must not be logged. Each page reapplies recipient access;
concurrent late commits may require a fresh first-page read.

Each item has exactly `id`, `type: "MOTION_PUBLISHED"`, `motionId`, `motionTitle`,
`membershipId`, `organizationId`, `unitId`, `createdAt`, and nullable `readAt`. Timestamps are UTC
ISO strings. Organization/unit context is the stored recipient membership's IDs;
the items contain no account IDs, emails, raw payloads, publisher identity or
voting evidence. The title is joined from the immutable published motion; it was
readable to the recipient when the notice was stored. It does not grant access to
current motion metadata after a tenure ends. Presentation text, labels and links
need the frontend's adapter.

`POST /notifications/read` requires exactly `{notificationIds: [<UUID>, ...]}`
and no query fields. The submitted list must have 1–50 IDs. A single read is a
one-ID list; duplicate IDs are normalized and collapsed within that bound. The
operation locks the owned rows in ascending UUID order, validates the whole set,
then updates only those rows in the same transaction. Any foreign/missing/legacy
ID gives a uniform 404 with nothing changed. Success is 204; replay preserves the
first read timestamp of each row. Overlapping batches use the same lock order.

The client sends only IDs it displayed. A notice stored after the page loaded, or
outside that explicit set, stays unread. There is no implicit all operation,
null/empty list, unread/reset or arbitrary filter. Atomicity is per request, not
across multiple requests. The BFF reloads the list after a read 404; list failures
use the existing error/retry state, per Oleksandr's response on #345.

Both candidate routes return `Cache-Control: private, no-store` and
`Vary: Authorization`, including validation/auth failures. Authentication derives
the actor. The bounded user lifecycle transaction rechecks active account status
and serializes with erasure; lock/statement timeouts use existing Core bounds.
Read state is the only persisted field changed. No schema migration is needed.

## Recipient policy

The candidate serves only publication-linked notices whose recipient membership
still names the active authenticated account, across all organizations. It keeps
notices for ended tenures while that identity link remains; a newly assigned
member gains no former recipient's notices. Oleksandr accepted ended-tenure history
on #345. Erasure revokes account access, ends open tenures and clears read timing.
The retained notices keep their recipient membership, as documented in
`notice-read-state-erasure.md`. Notices confer no right to read a motion after membership access changes; a destination may refuse access.

## Owner decisions before registration

Oleksandr accepted the paged envelope, ordering/page size, session-derived unit
labels/links, ended-tenure history, 204 and 404 behavior, and error UX on #345.
This revision implements his requested title field and explicit atomic batches.
The BFF still needs its adapter, paged loading and displayed-ID submission; its
current bare-array/null proxy is not compatible. Request a fresh review of the
amended contract and implementation. Registration and browser acceptance remain
separate; no frontend or runtime wiring is changed by this revision.

Only existing publication notices are covered here. Opening/closing fanout,
WebSockets (#201), dashboard composition, generic legacy notices and broader
retention changes are out of scope. No buildApp/index/environment imports,
frontend edits, worker activation, VMS change or outbound message is introduced.


## Initial candidate validation (before contract adjustments)

Node 24.18.0: Core typecheck and the full 730-test API suite pass. The focused
PostgreSQL 18.6 run passes 37 publication and notice HTTP/database checks using a
non-superuser CREATEDB owner. These include native-microsecond pagination ties,
per-membership/co-owner read independence, strict input/private responses, ended
tenure/replacement isolation under the candidate policy, lock timeouts and real
erasure committed after both list and read authentication snapshots.

Disposable controls remove the list recipient filter, remove the write recipient
filter, overwrite the first read timestamp on replay, and reverse cursor direction.
Each failed the intended assertion; source was restored after each. The final notice suite
is rerun after restoration. The full database suite, BFF/browser acceptance,
large-history query performance and runtime activation are separate checks.


## Title and displayed-ID batch revision — 8 November 2026

Implements Oleksandr's two requested changes on #345 and corrects Mikhail's
retention wording. The recipient link is retained; erasure does not unlink it.
No startup/route registration or BFF implementation is added.

Core typecheck and the full 730-test API suite pass. All 22 focused PostgreSQL
checks pass (11 notice cases and 11 existing account-erasure cases), including
atomic mixed-set refusal, reversed overlapping batches, duplicate/case-normalized
IDs, the 50-ID bound, unseen/later notices staying unread, and distinct immutable
titles available to the original recipient after their tenure ends. The final 11
notice cases pass again after restoring negative controls.

Four disposable controls fail the intended assertions: bypass whole-set recipient
validation, overwrite a first read time on replay, accept a 51-ID batch, and
replace the motion title with generic text. Source is restored after each.
Full DB, BFF/browser, deployment and large-history performance acceptance remain
separate. Fresh owner review of the amended contract is requested.
