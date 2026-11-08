# Publication notice candidate — #194 / #168

Contract reconciliation, 8 November 2026. Core-only candidate, not a registered
application API or frontend acceptance. References: #169 frontend review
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

Each item has exactly `id`, `type: "MOTION_PUBLISHED"`, `motionId`, `membershipId`,
`organizationId`, `unitId`, `createdAt`, and nullable `readAt`. Timestamps are UTC
ISO strings. Organization/unit context is the stored recipient membership's IDs;
the items contain no account IDs, emails, raw payloads, publisher identity or
voting evidence. Presentation text, labels and links need the frontend's adapter.

`POST /notifications/read` requires exactly `{notificationId: <UUID>}` and no
query fields. It marks only that row, preserves the first read timestamp on
replay, and returns 204. Foreign/missing/non-publication rows uniformly return
404. Null/omitted IDs, mark-all, unread/reset and arbitrary filters are absent.

Both candidate routes return `Cache-Control: private, no-store` and
`Vary: Authorization`, including validation/auth failures. Authentication derives
the actor. The bounded user lifecycle transaction rechecks active account status
and serializes with erasure; lock/statement timeouts use existing Core bounds.
Read state is the only persisted field changed. No schema migration is needed.

## Recipient policy requiring consumer acceptance

The candidate serves only publication-linked notices whose recipient membership
still names the active authenticated account, across all organizations. It keeps
notices for ended tenures while that identity link remains; a newly assigned
member gains no former recipient's notices. This is a candidate history policy,
not a newly accepted frontend rule. Erasure revokes account access and unlinks
retained notice recipients under the existing policy. Notices confer no right to
read a motion after membership access changes; a destination may refuse access.

## Owner decisions before registration

Oleksandr should accept/adjust the minimal DTO and unit-label/link mapping, the
paged envelope/newest ordering/fixed page size, ended-tenure history, single-item
204 behavior and failure UX. Mark-all needs a separately agreed visible-set and
concurrency boundary; it is not inferred from the mock's null operation. The BFF
will need an explicit adapter and paged loading, not a silent proxy of this shape.
Runtime registration and browser acceptance follow that agreement separately.

Only existing publication notices are covered here. Opening/closing fanout,
WebSockets (#201), dashboard composition, generic legacy notices and broader
retention changes are out of scope. No buildApp/index/environment imports,
frontend edits, worker activation, VMS change or outbound message is introduced.


## Candidate validation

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
