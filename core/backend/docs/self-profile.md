# Self-service name editing (#261)

Core implementation of the [agreed frontend/Core contract](https://github.com/mike-k-git/agora/issues/261#issuecomment-6609818201).

## HTTP contract

`GET /auth/me` and `PATCH /auth/me` return the same current-user projection:
`id`, `email`, nullable `firstName`, nullable `lastName`, the existing nullable
combined `name`, and existing `organizations`. The additive stored parts let the
frontend edit names without splitting a display name. Existing null parts stay
null until supplied. Successful and failed responses use `Cache-Control: no-store`.

PATCH accepts a strict, nonempty subset of `{ firstName, lastName }`. Each supplied
value must be a string, is trimmed, and must contain 1–255 Unicode code points
after trimming. NUL and malformed Unicode are rejected. Unknown properties,
`null`, blank strings, nonstrings and an empty object return generic 400 errors.
Omitted fields remain unchanged; clearing a part to null is not supported.
The existing body-size limit still applies. HTTP validation happens before the
authentication pre-handler, so invalid input can return 400 before token checks.

The bearer identity is the only edit target. Missing/invalid credentials or an
inactive account return 401. Bounded lifecycle contention returns a retryable,
generic 503; unexpected persistence failures remain generic 500 errors. No input,
name parts or provider causes are copied into public errors or request logs.

## Persistence and concurrency

The repository independently validates input, starts a Read Committed transaction,
sets the existing lifecycle lock/statement limits, and acquires the same exclusive
user-row lifecycle lock used by erasure. It rechecks active status after obtaining
that lock. It never upgrades a shared lock while another editor is waiting.

Only supplied fields are written. Disjoint concurrent edits survive; overlapping
edits keep the last committed value. The response is a current-user readback and
may include a later concurrent edit. A trimmed no-op does not write the row or
advance `updatedAt`. If erasure wins first, editing is refused. If editing wins
first, erasure clears those edits. Editing cannot restore erased personal data.

No email, password, OAuth, TOTP, refresh session, membership, organization role,
frozen governance right, or schema is changed by this operation. There is no VMS
call or shared Core/VMS contract change.

## Frontend handoff and acceptance

Deploy Core before a frontend that consumes the new stored parts or sends PATCH.
Existing consumers retain the `name` field; the current frontend Zod object
strips additive fields. There is one coordinated frontend requirement:
`core/frontend/src/lib/auth/core-client.ts` currently validates `name` with
`z.string().max(511)`, which counts UTF-16 units. Core now allows up to 511
Unicode code points in the combined display name, so sufficiently long names
with non-BMP characters (for example emoji) would be rejected by that consumer.
Before enabling the editing form, the frontend owner must align that validator
with the agreed code-point limit and expose the stored parts in its session/BFF.
This source inspection is not a consumer runtime or browser test.

The frontend/BFF form and browser acceptance remain the frontend owner's separate
work. This Core change does not claim browser, deployment or end-to-end acceptance.

The API tests cover partial edits/readback, strict validation, Unicode length
bounds, active actor scoping, no-store responses, OpenAPI and log privacy. The
PostgreSQL tests observe real blocked sessions before releasing locks: disjoint
and overlapping edits, both orderings against real erasure, bounded timeout and
rollback, no-op row version/timestamp, and preservation of credentials, sessions
and organization rights. They use isolated disposable databases with normal
immutable guards enabled.
