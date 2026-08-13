# What the frontend needs from Core

Written from the frontend side, for whoever builds the endpoints — or for us,
if we end up serving them from Next.js instead.

Every route below already exists as a Route Handler under `src/app/api/**`, and
every one of them **already calls the backend**. There is no per-domain opt-in:
the single switch is `USE_MOCK_DATA`, and unless it is `true` each handler
forwards upstream and reports what came back. An endpoint that does not exist
yet therefore surfaces as a `501` naming the method and path, not as a screen
that quietly shows invented data. `src/app/api/bylaws/route.ts` is the worked
example of the shape.

That is what makes this document a to-do list rather than a wish: anything
below that is still unbuilt is already visible in the running app and in its
logs.

**Payload shapes are not repeated here.** `src/lib/api/types.ts` is the source
of truth and is kept exhaustive. This document covers what each endpoint is
*for*, what it must *enforce*, and where the current backend falls short.

---

## Where things stand

| | |
|---|---|
| Implemented | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `GET /auth/me`, `GET /health`, `GET /ready` |
| Frontend connector | login only. Refresh and logout are shipped on the backend and **not** consumed here — see §1.2 and §1.3, which is now the highest-value gap |
| Blocking | `GET /auth/me` returns `{id, email}` and nothing else |
| Data endpoints | none — every call in §2 currently answers `501` |

The frontend can already authenticate against the real backend. It cannot yet
learn *which buildings* an account belongs to, so `AGORA_AUTH_BRIDGE=1`
resolves that half from the demo store. Section 1 is what retires the bridge.

---

## 1. Auth — blocking

### 1.1 Extend `GET /auth/me` — highest priority

Today it answers `{id, email}`. The session needs everything in `AuthIdentity`
(`src/lib/api/types.ts`). Missing:

| Field | Why the frontend needs it | Must enforce |
|---|---|---|
| `name` | shown in the header menu and on every record the viewer authored | — |
| `memberships[].orgId` / `orgName` | lists span buildings when "all buildings" is selected; a record that cannot say where it is from is unreadable | only buildings this account belongs to |
| `memberships[].orgAddress` | distinguishes two buildings with the same name | **column does not exist** — see §4 |
| `memberships[].isAdmin` | decides whether the admin panel is offered at all | held **per building** — admin of one says nothing about another |
| `memberships[].unitRole` | `OWNER` / `TENANT` / `null`; decides which votes the unit is eligible for | derived from the unit, not stored on the membership |
| `memberships[].unit` / `unitId` | shown as "Unit 3B"; `unitId` scopes the ballot | |

`memberships` must never be empty for an account that can sign in. An account
with no building is currently refused with a `403` and a message saying so.

Once this ships, delete `AGORA_AUTH_BRIDGE` and the branch it guards in
`src/lib/auth/provider.ts`.

### 1.2 `POST /auth/refresh` — shipped, not yet consumed

The backend rotates refresh credentials, fixes the family expiry and logs
replay attempts. Login and refresh both return the same bundle:
`{accessToken, refreshToken, tokenType, expiresIn, refreshExpiresAt}`.

The frontend does **not** use it yet. `src/lib/auth/core-client.ts` parses only
`accessToken`, `tokenType` and `expiresIn`, so a session still dies after
fifteen minutes and `src/lib/api/upstream.ts` turns the resulting `401` into
"Your session has expired. Sign in again."

Closing that gap is frontend work, not a backend request:

1. carry `refreshToken` and `refreshExpiresAt` in the session cookie beside the
   access token — they are as sensitive as it is and belong in the same place
2. on `401` from `proxyJson`, rotate once and retry; on a second failure, clear
   the session
3. rotation returns a *new* refresh credential, so the cookie has to be
   re-issued on every refresh — a dropped successor logs the viewer out, and a
   replayed predecessor revokes the whole family by design

### 1.3 `POST /auth/logout` — shipped, not yet consumed

Idempotently revokes the family named by the credential in the body. Signing
out currently deletes only this app's cookie, so the backend family outlives
it. Wire this into `logout()` in `src/lib/auth/actions.ts` together with §1.2.

### 1.4 Registration is a dead end

`POST /auth/register` creates a user with no membership. That account can log
in and then reach nothing, because every screen is scoped to a building. Either
registration accepts an invite (the `invites` table exists and is unused), or
the flow starts from an invite link instead. **Product decision, not just an
endpoint.**

---

## 2. Data endpoints

Ordered by what unblocks the most screens. Each row names the frontend caller
in `src/lib/api/client.ts`.

### 2.1 Buildings, units, memberships — unblocks everything

No API exists for any of it. Without these, buildings can only be created with
raw SQL.

| Endpoint | Serves | Must enforce |
|---|---|---|
| `GET /organizations` | the building switcher | only buildings the caller belongs to |
| `POST /organizations` | creating the first building | who is allowed? see §5 |
| `GET /units` | `getUnits` → residents list | scope from the session; spans buildings when the panel does |
| `POST /organizations/{id}/units` | building setup | |
| `GET /units/{unitId}` | `getUnit` → unit detail | |
| `PUT /units/{unitId}/{role}` | `assignResident(unitId, role, email)` | `role` is `owner` \| `tenant`; assigning to an email with no account should invite, not fail |
| `DELETE /units/{unitId}/{role}` | `removeResident` | |
| `POST /organizations/{id}/admins` | granting administrator rights | |

The residents list is `GET /units` rather than a path under one organization:
the building comes from the session (§3.2), and an administrator viewing "all
buildings" needs the units of every building the panel covers, which no
single-org path can express.

Voting weight per unit is read by the residents screen. If it is not a stored
column, say how it is derived.

### 2.2 Motions — the centre of the product

| Endpoint | Serves | Must enforce |
|---|---|---|
| `GET /motions?scope=active\|past` | `getMotions` | drafts visible **only** to accounts that may publish; see §3.4 for the scope split |
| `GET /motions/{id}` | `getMotion` | another building's motion → **404, not 403** |
| `POST /motions` | `createMotion({...,publish})` | admin panel only; `closesAt > opensAt`; quorum 1–100 |
| `POST /motions/{id}/vote` | `vote` | **resident panel only**; unit must be eligible for the vote type; motion must be `OPEN`; one ballot per unit, re-votable while open |
| `POST /motions/{id}/cancel` | `cancelMotion` | admin only; only from `PUBLISHED` or `OPEN`; reason required |
| `POST /motions/{id}/seal` | `sealMotion` | admin only; refuse while voting is open; on a passing amendment, apply it to the bylaws in the same transaction |

**The status enum is shared.** `MotionStatus` in `src/lib/api/types.ts` now
mirrors `motion_status` in `schema.prisma` exactly — ten values. A value the
backend emits that the frontend does not know is a blank badge, so any change
to that enum needs both sides.

Two rules the frontend already assumes:

- A vote that misses quorum is `CANCELLED_NO_QUORUM`, **not** `CLOSED_NO`. It
  was not rejected; it did not happen.
- `CANCELLED_BY_ADMIN` and `CANCELLED_NO_QUORUM` are separate because they have
  different authors — one is the rules, one is a person.

### 2.3 Bylaws — the worked example

| Endpoint | Serves | Must enforce |
|---|---|---|
| `GET /bylaws?includeRepealed=` | `getClauses` | scope from session |
| `GET /bylaws/{clauseId}` | `getClause` | other building → **404** |
| `GET /bylaws/options?orgId=` | the amendment picker on the create-motion form | active clauses only; caller administers `orgId` |

`orgId` is a query parameter here and **nowhere else** — a form that can raise a
motion in any building the administrator covers has to say which one first.

A clause carries `status` (`active` / `superseded` / `repealed`) and a version
history. The rulebook changes **only** through a sealed motion; there is no
endpoint that edits a clause directly, and there should not be.

### 2.4 Proposals

| Endpoint | Serves | Must enforce |
|---|---|---|
| `GET /proposals?status=open\|archived` | `getProposals` | |
| `GET /proposals/{id}` | `getProposal` | |
| `POST /proposals` | `createProposal` | **resident panel only** |
| `POST /proposals/{id}/react` | `react(id, "up"\|"down"\|null)` | resident only; one reaction per membership; `null` withdraws |
| `POST /proposals/{id}/archive` | `archiveProposal` | admin only; reason required |

### 2.5 Aggregates

| Endpoint | Serves | Notes |
|---|---|---|
| `GET /dashboard` | `getDashboard` | shape differs by panel — resident and admin dashboards are different types |
| `GET /notifications` | `getNotifications` | |
| `POST /notifications/read` | `markNotificationsRead(id \| null)` | `null` = mark all |
| `GET /search?q=` | `search` | spans bylaws, motions and residents; minimum query length is 2 |
| `GET /settings` / `PATCH /settings` | `getSettings`, `updateProfile` | |

Dashboard and notifications are the **only** two that may span buildings. Every
other endpoint answers for exactly one.

### 2.6 Chat

`POST /chat {question}` returns an answer with citations into the bylaws.
Nothing is implemented on either side; the screen is a stub. Lowest priority.

---

## 3. Rules that apply to every endpoint

### 3.1 Errors

`{ "detail": "..." }` with a meaningful status. **Already matches** — the
frontend parses exactly this today, including FastAPI's array form for
validation failures.

The message goes to the user unchanged, so it should say what to do, not what
broke.

The envelope carries a second job: it is how the frontend tells "no such
record" apart from "no such route". A `404` **with** `detail` is treated as the
backend's answer and passed through; a `404` **without** it is read as a route
the backend does not serve, and reported as `501 … is not implemented on the
backend yet`. A framework's default not-found reply does not use `detail`, so
this works out of the box — but an endpoint that answers `404` for a missing
record must include `detail`, or a working access rule will be reported as a
missing endpoint.

### 3.2 The building is never a request parameter

It comes from the session. The caller says who they are; the server decides
what that means. The one exception is `/bylaws/options?orgId=` (§2.3).

### 3.3 Cross-building access returns 404

Not `403`. A `403` confirms the id exists, which tells the caller about a
building they have no business knowing about.

### 3.4 Panels are the access model

Two panels, `resident` and `admin`, and the same person switches between them.
The full matrix is `src/lib/auth/permissions.ts` — the frontend reads it to
decide what to render, and the backend must enforce the same table.

The part that is easy to get wrong: **an administrator cannot vote, create a
proposal, or react to one.** Not because they lack the right, but because those
belong to the resident panel. Running a vote and taking part in it are separate
jobs, and the record has to say which hat was on.

Also: administrator rights are held **per building**. Admin of one building is
an ordinary resident in every other.

### 3.5 Turnout is private

Administrators see that a motion is in flight and, after sealing, its result.
They must **not** be able to see who has voted or how many have voted while it
is open. The unit-participation view exists but is restricted to motions that
are no longer open, for the same reason.

---

## 4. Schema gaps

| | |
|---|---|
| `organizations` has no address column | the frontend shows `orgAddress` on the building switcher. Add it, or tell us to drop the field |
| `super_user` holds only `id` | not referenced by any API and not linked to `users`. See §5 |
| `invites` is unused | needed for §1.4 |
| `memberships.type` is `varchar` | the frontend expects `OWNER` \| `TENANT`. Worth an enum |
| `motions.quorum_threshold` is `Decimal` | the frontend sends an integer percentage, 1–100. Confirm the unit |

---

## 5. The open question: who creates the first building?

`POST /organizations` cannot be authorised by membership — the caller is not a
member of a building that does not exist yet. So it needs either a superuser
role or an out-of-band setup path.

`super_user` exists as a table with one column and no relations. The frontend
already reserves a `superuser` role in `permissions.ts` that nothing returns.

Note that a **building administrator** does not need this: that is a row in
`organization_admins`, granted by someone who already administers the building.
The superuser is only needed to bootstrap the very first one.

Until it is decided, buildings are created with SQL against `core-db`.

---

## 6. If we serve these from Next.js instead

Everything above stays true as a specification; only the host changes. The
Route Handlers in `src/app/api/**` already have the right shape — session
resolution, per-building scoping and the `{detail}` envelope are done in
`src/lib/api/handler.ts` and would be reused as-is.

What a BFF would have to take on that the store currently fakes:

- a database and migrations of its own, or shared access to `core-db`
- the sealing transaction (tally, apply the amendment, write the anchor)
- notification fan-out on publish, open, closing-soon and result

What it would **not** need to duplicate: auth. `POST /auth/login` already works
and the token flow is wired. A BFF would keep calling it.

The honest trade: this is faster to a working product and puts governance logic
in a Node process that was meant to render pages. If the split happens, it
should be a deliberate decision with a date on it, not a drift.
