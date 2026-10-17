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

Last checked against `origin/main` (`db14dbd`) on 2026-08-29.

| | |
|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/account-erasure`, `GET /auth/me`, `GET /health`, `GET /ready` |
| Organizations | `GET /organizations`, `GET /organizations/{id}`, `PATCH /organizations/{id}`, `POST /organizations/{id}/units`, `PATCH /units/{id}`, `DELETE /units/{id}` |
| Memberships | `GET`/`POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |
| Invites | `POST`/`GET /organizations/{id}/invites`, `DELETE /invites/{id}`, `POST /invites/claim` |
| Onboarding | `POST /organizations/requests`, `GET /organization-requests`, `PATCH /organization-requests/{id}` |
| Frontend connector | the full auth cycle — login, refresh, logout (§1.2, §1.3), the session identity (§1.1) and the resident directory (§2.1) |
| Blocking | nothing in auth. Superuser status is still unreported, which blocks §5 alone |
| Governance endpoints | none — motions, proposals, bylaws, aggregates and chat all answer `501` |

| Memberships | `GET`/`POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |

The frontend authenticates against the real backend and takes the identity
exactly as Core gives it. That is now the account, its name, and every building
it may act in, so a real login reaches the app: the panels are decided, the
switcher has entries, and §2.1's fan-out has buildings to fan out over.

Membership responses include `accountActive`, derived from the linked user's
`anonymizedAt`. The frontend uses it to derive `UnitSummary.status`; it does
not use `userEmail` as an account-lifecycle signal.

An earlier version filled the gap from the demo store, matched by email. It is
gone: `POST /auth/register` is public and unverified, so guessing a seeded
address was enough to be handed that account's administrator rights. Guessing an
email is not authorisation. Memberships come from Core or they do not come at
all — which is now a statement about where they come from rather than about
their absence.

**What is missing has changed in kind.** It is no longer identity but
governance: motions, proposals, bylaws and notifications have no endpoints, so
the half of the product that votes exists only in the demo store. Sections 2.2
to 2.6 are that list.

---

## 1. Auth — blocking

### 1.1 `GET /auth/me` carries the caller's access — **delivered**

The entry at the top of this document for months, and done. The endpoint answers
the account **and every building it may act in**:

```json
{
  "id": "uuid",
  "name": "string | null",
  "email": "string",
  "organizations": [
    {
      "organizationId": "uuid",
      "organizationName": "string | null",
      "organizationAddress": "string | null",
      "isAdmin": true,
      "memberships": [
        { "membershipId": "uuid", "unitRole": "OWNER", "unit": "3B", "unitId": "uuid | null" }
      ]
    }
  ]
}
```

Guaranteed, read from the merged code: one entry per building with its units
grouped underneath; `isAdmin` independent of units, so an administrator who
lives elsewhere arrives with `memberships: []`; only memberships in force
(`validTo === null || validTo > now`); a deterministic order — organizations by
name then id, memberships by unit, unit id, membership id.
`POST /auth/register` deliberately still answers `{id, email}`.

One gap in that filter: `validFrom` is **not** checked, so a membership dated to
start next month is already in the response, while the resident directory reads
both ends of the window. The two can legitimately disagree by one row.

#### Why the shape is nested — do not flatten it back

The first revision served a flat list, one row per building and one unit per
row. Review rejected it, and the reason is the whole point of the shape:

> a person who owns 1A and rents 5B in the same building received one of the two
> roles and lost the other.

Silent data loss, in the one structure every capability check reads. Each tenure
carries its own rights and its own ballot (§2.2). The frontend mirrors the
nesting in `OrgMembership.units`, mapped once at the boundary in
`src/lib/auth/provider.ts`. A "simplification" here reintroduces the defect.

#### Two nullable fields the frontend defends against

- `organizationName` is nullable. No API write path can produce null — the
  request form and `PATCH` both require `min(1)` — but the column allows it, and
  a name is what the building switcher sorts by. The frontend renders a
  placeholder and sorts on the rendered label rather than throwing.
- `unitId` is nullable **inside a non-empty membership**: a row can name a role
  and no unit. That combination grants the resident panel and no ballot, so it
  is branched on explicitly rather than skipped. If it is unreachable through
  the API, narrowing the schema to a required uuid would be welcome; if it is
  reachable, what it means belongs in `CONTRACTS.md`.

#### Empty memberships are a valid session

An account with no buildings gets `200` and `organizations: []` (issue #91), and
`src/proxy.ts` routes it to `routes.welcome` — where it can paste an invitation
code and join one. That page used to catch *every* Core login; it now catches
only new accounts, which is what it was built for.

#### What is still owed here

| | |
|---|---|
| **Superuser status** | `/auth/me` says nothing about it, so §5's review dashboard cannot decide whether to render and the whole onboarding flow stays unbuilt. Third time of asking |
| **Names in the membership serializer** | `name` arrives for the *caller*; `GET /organizations/{id}/memberships` still selects only `userEmail`, so the resident directory names neighbours by address |
| **A validity window on `organization_admins`** | `memberships` has `valid_from`/`valid_to`; the admin relation has neither, so revoking rights deletes the row and leaves no record they were held. For a product whose point is an auditable decision trail, worth a second look before it matters |

### 1.2 `POST /auth/refresh` — **consumed**

Nothing is asked here. Recorded because the frontend depends on three
properties of the implementation, and changing any of them breaks sessions
silently.

Login and refresh return the same bundle. The frontend keeps all of it in its
own httpOnly cookie and, 30 seconds before the access token expires, spends the
refresh credential and re-issues the cookie (`getUpstreamCredential` in
`src/lib/auth/session.ts`).

| Behaviour | What breaks if it changes |
|---|---|
| refresh credentials **rotate** — one use each | the successor is stored and the predecessor discarded; a non-rotating credential is harmless, a *silently* non-rotating one hides bugs |
| a replayed credential revokes the **whole family** | concurrent refreshes are collapsed into one in-flight call for exactly this reason. Without the guard, one page load with four queries would sign the viewer out |
| `refreshExpiresAt` is the family's **fixed** ceiling and does not move | it is treated as the hard limit; if it started sliding, sessions would become unbounded |

The collapse is per Node process. Several instances behind a load balancer can
still race; Core's replay detection is the backstop and the consequence is a
forced sign-in, not a wrong answer.

### 1.3 `POST /auth/logout` — **consumed**

`logout()` in `src/lib/auth/actions.ts` reads the refresh credential, calls this
endpoint, then clears the cookie. Best-effort on purpose: the cookie is cleared
whether or not Core answers, because a viewer who cannot sign out because the
backend is down is worse off than one whose family outlives the click.

Relies on the endpoint being **idempotent**, which it documents itself as being.

### 1.4 Registration, and the way out of it

`POST /auth/register` creates a user with no membership, and that account can
sign in and reach nothing. Two paths lead out, for different people:

| Who | Path | State |
|---|---|---|
| joining an existing building | `POST /organizations/{id}/invites` → `POST /invites/claim` | **wired.** An administrator invites, the person claims from `/welcome` |
| nobody's building yet | `POST /organizations/requests` → superuser review (§5) | **not wired**, and cannot be: nothing reports superuser status |

---

## 2. Data endpoints

Ordered by what unblocks the most screens. Each row names the frontend caller
in `src/lib/api/client.ts`.

### 2.1 Buildings, units, memberships — shipped, with three gaps

PR #90 built this surface. `GET /units` — which earlier drafts of this document
asked for — **has been dropped**, and the reasoning is worth keeping because it
decides where this kind of question gets answered from now on.

#### Why there is no `GET /units`

Core holds a token, not a session. It cannot tell which panel the viewer is
standing in, and for an account that administers one building and rents in two
others there is no single correct answer to "which units are mine". Answering
it needs either a `scope` parameter — which §3.2 rules out — or a session,
which Core deliberately does not have.

The frontend does have one. `src/app/api/residents/route.ts` resolves
`resident:view` against **each membership** and issues one upstream read per
building the viewer actually administers. §3.2 still holds: the browser names
no organization, and the org id in the upstream path is derived server-side
from the session.

#### What the directory is assembled from

| Endpoint | Serves | Must enforce |
|---|---|---|
| `GET /organizations` | the building switcher | only buildings the caller belongs to. **Needs §1.1's four extra fields** |
| `GET /organizations/{id}` | the unit spine of the directory — every unit, including empty ones | administrator or member only |
| `GET /organizations/{id}/memberships` | who occupies those units | **administrator only** — a resident of the same building must not receive it |
| `POST /organizations/{id}/units` | building setup | |
| `PATCH` / `DELETE /units/{id}` | editing and retiring a unit | administrator of that unit's organization |
| `POST /organizations/{id}/invites` | **inviting a resident — the only assignment path there is** | administrator only |
| `GET /organizations/{id}/invites` | the pending invitations shown on a unit | administrator only |
| `DELETE /invites/{id}` | withdrawing one | administrator only |
| `PATCH /memberships/{id}` | ending a tenure by setting `validTo` | administrator only |
| `POST /organizations/{id}/memberships` | seating somebody the building already knows, by the `userId` its membership list now serves | see below |

The join lives in `src/lib/api/core-residents.ts`: units from the organization
detail, occupants from the membership list, matched on `unitId` and filtered to
the memberships in force right now (`validFrom`/`validTo`). Ended memberships
stay in the response — they are governance history — and the directory shows
the present.

#### Three fields of `UnitSummary` that Core cannot answer

These are filled in the least dishonest way available and every one of them is
a real gap, not a frontend preference.

| Field | Filled with today | What it needs |
|---|---|---|
| `ownerName` / `tenantName` | the **email** from `memberships.userEmail` | `users.first_name` / `last_name` exist but the membership serializer does not select them. An email renders acceptably under the "Owner"/"Tenant" label, but it is not what the field is called |
| `status` | always `"active"` | Core has no notion of a decommissioned unit. Deriving it from "has no members" would be wrong — a vacant unit is one an administrator still has to fill, not one that left the building |
| `votingWeight` | `null`, and the screen prints "—" instead of a share | **no weight column exists anywhere in `schema.prisma`** |

`votingWeight` is the one that matters. A share of the vote is a governance
fact; `1`, `0` or an equal split would each render as a claim nothing stored
actually supports, so the frontend refuses to invent one. Two things are needed
and they are separate decisions:

1. **Where the weight lives.** A column on `units` is the obvious home. If it
   is instead derived — floor area, share of the freehold, one-vote-per-unit —
   say so and say from what, because the derivation is then a governance rule
   and belongs in the bylaws, not in a serializer.
2. **Who may see and change it.** Confirmed on our side: every resident sees
   the weights of their own building, because a vote whose weights are secret
   cannot be audited by the people bound by it. Whether an administrator may
   *edit* one is still open — if yes, it needs its own endpoint and an entry in
   the admin log, since changing a weight changes the outcome of every future
   vote.

#### Adding a resident takes whichever of two routes works

`POST /organizations/{id}/memberships` takes `{userId, unitId, role}`. That id
used to be unobtainable — the record carried it and the serializer dropped it,
which made this an endpoint no client could call. It is served now, so the
building's own membership list identifies anybody who has ever held a unit
there, and seating them is a single write with nothing to send.

Ended tenures still count: somebody who moved out is a known account, so moving
them back in is an assignment.

What remains unobtainable is a user the building has never seen — no endpoint
turns an arbitrary email into one, and adding a lookup would mean deciding what
an administrator may learn about an address they typed. Until that question is
answered, a stranger is invited, which is also the honest path: they accept
rather than being placed.

Two consequences to close:

- **Nothing delivers the token.** Core has no mailer, so the claim credential
  comes back in the response body and an administrator passes it on by hand.
- **The token is a bearer credential.** `claimInvite` finds the invite by token
  hash and never compares the invited address with the caller's, so whoever
  opens the link joins the unit under whatever account they are signed into.
  The UI labels it as one; that is a mitigation, not a fix.

#### Still missing

- `GET /units/{unitId}` — `PATCH` and `DELETE` on that path exist, the read does
  not. The frontend assembles the unit from the organization detail plus the
  membership and invite lists, so this is a cost rather than a blocker. The
  unit's participation history has no source at all and depends on motions
  (§2.2) existing.
- `POST /organizations/{id}/admins` — granting administrator rights. The table
  is there, no endpoint writes it.
- Nothing reports **superuser status**, which blocks §5 entirely.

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

**Correction to an earlier draft.** This document used to say that the
dashboard and notifications were the only two endpoints that may span
buildings. That was never true of the code and is not the rule. The building
switcher offers "all buildings" to anyone with more than one, so every *list*
the switcher can be pointed at spans them: motions, proposals, bylaws, the
resident directory, the dashboard and notifications. In `src/app/api/**`,
eighteen handlers take `withScope` and three take `withSession`.

What is true, and is the part that matters: **spanning buildings never widens
rights.** Rights are held per building, so a handler resolves each capability
against each membership — see the note on `withScope` in
`src/lib/api/handler.ts` and the worked example in
`src/app/api/residents/route.ts`. An endpoint scoped to one building is the
narrower case, not the safe default.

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

### 3.2 The building is never a request parameter — **at the browser boundary**

Earlier drafts stated this flatly, and read as if PR #90's
`/organizations/{id}/…` paths broke it. They do not. The rule binds one
boundary and not the other:

| Boundary | Rule |
|---|---|
| browser → this app | **never** names a building. The session does. A page that could pass an org id could pass someone else's |
| this app → Core | **may** name one, because the id was derived server-side from the session, not accepted from the caller |

`src/app/api/residents/route.ts` is the worked example: the browser calls
`/api/residents` with no parameters, and the handler fans out to
`/organizations/{id}/…` for each building the viewer administers.

So org-scoped paths on Core are correct, and in fact preferable — they make the
scope explicit rather than implicit in a token. What Core must still enforce is
that the caller may see the organization named in the path, which
`findOrganizationForAdmin` already does.

Creation is the exception at the browser boundary, and it is unavoidable: a
motion or a unit that does not exist yet cannot carry its own building, and the
session may be pointed at every building at once. `POST /api/motions` and
`POST /api/residents` therefore take an `orgId` in the body — and immediately
resolve it against the viewer's own memberships (`membershipFor` in
`src/lib/auth/viewer.ts`, `viewerIn` in the demo store), so the id is a request
and never a grant. A building the account does not hold answers `404`.

`/bylaws/options?orgId=` (§2.3) is the one read that does the same.

### 3.3 Cross-building access returns 404

Not `403`. A `403` confirms the id exists, which tells the caller about a
building they have no business knowing about.

PR #90 already behaves this way — `findOrganizationForAdmin` returns null for an
organization the caller cannot see and the route answers `404`. Nothing to
change; recorded so it stays that way.

### 3.4 Panels are the access model — **and Core cannot enforce them**

Two panels, `resident` and `admin`, and the same person switches between them.
The full matrix is `src/lib/auth/permissions.ts`.

Earlier drafts said "the backend must enforce the same table". That was wrong,
and it asked for something impossible. **Core holds a token, not a session.**
The panel is a choice the viewer makes and the session records; no claim in a
JWT can tell Core which hat is on, and adding one would mean trusting the
caller to declare their own access level.

So the table splits:

| Enforced by | What |
|---|---|
| **Core** | per-building facts: is this caller an administrator of this organization, is their membership in force, does this record belong to a building they can see |
| **this app** | the panel split: which of those rights apply *right now*, given the hat the session says is on |

The part that is easy to get wrong, and the reason the split exists: **an
administrator cannot vote, create a proposal, or react to one.** Not because
they lack the right, but because those belong to the resident panel. Running a
vote and taking part in it are separate jobs, and the record has to say which
hat was on. Core cannot make that distinction and should not try.

Also: administrator rights are held **per building**. Admin of one building is
an ordinary resident in every other — which Core *can* and must enforce.

**Consequence worth stating plainly:** this makes the BFF part of the security
boundary rather than a convenience layer. If Core ever gains a second client,
the panel rules would have to move or be duplicated. Today there is one client
and that is fine; it should be a deliberate fact, not a surprise.

### 3.5 Turnout is private

Administrators see that a motion is in flight and, after sealing, its result.
They must **not** be able to see who has voted or how many have voted while it
is open. The unit-participation view exists but is restricted to motions that
are no longer open, for the same reason.

---

## 4. Schema gaps

### 4.1 Which gaps a BFF can close, and which it cannot

A fair question, given how much this app assembles itself: **if the frontend
joins and reshapes anyway, is a schema gap still a schema gap?**

Usually not. The test that separates the two:

> A BFF can join, reshape, rename, filter and derive. It cannot invent a fact
> nobody recorded.

Most of what sat on this list was the first kind and is gone. `UnitSummary` is
assembled from two unrelated Core endpoints and needed no schema change to
exist. `users.first_name` is stored and simply not selected — a serializer gap,
not a schema one, now tracked in §1.1 and §2.1.

What survives the test is short.

### 4.2 What is actually missing

Re-checked against `schema.prisma` on PR #90.

| | | Derivable by the BFF? |
|---|---|---|
| **no voting weight anywhere** | not on `units`, not on `memberships`. The residents screen shows a share of the vote and prints "—" for all of it | **No.** Nothing stored implies it. The pure case: assembly cannot conjure a governance fact |
| **`super_user` holds only `id`** | no relation to `users`, and nothing in a token or in `GET /auth/me` reports it. §5's superuser dashboard cannot decide whether to render | **No.** The fact exists in a table nothing exposes, so there is no input to derive from |
| `motions.quorum_threshold` is `Decimal` | the frontend sends an integer percentage, 1–100 | Not a gap — a **unit question**. Confirm it and this closes |

Closed by PR #90 and struck from the old list: `organizations.address` now
exists, `memberships.type` is a `MembershipType` enum, `invites` is in use.

### 4.3 One the frontend should probably drop instead

`units` has no status column, and the frontend's `UnitStatus`
(`"active" | "inactive"`) has no product requirement behind it that anyone has
named. The Core adapter fills `"active"` unconditionally.

Rather than ask Core for a column to satisfy a type, the question belongs the
other way round: **does a retired unit mean anything to this product?** If not,
deleting `UnitStatus` removes a field from the wire type, a branch from two
screens and a fixture from the demo store, and asks Core for nothing at all.

---

## 5. Onboarding: decided

**Settled at the meeting of Monday 2026-08-10.** This section used to be an
open question; it is now a specification of agreed behaviour, and PR #90 has
already built the backend half.

### The decision

**The superuser creates the first organization.** Not an administrator, not a
self-service form, and not SQL.

1. Someone with no building submits a request from the public site —
   `POST /organizations/requests`.
2. It lands in a **superuser dashboard**: a minimal surface with full access,
   whose first and for now only job is reviewing those requests.
3. On approval the organization exists and the requester becomes its
   administrator — `PATCH /organization-requests/{requestId}`.
4. From there the building administrator is self-sufficient: they create units
   and invite residents without us. The superuser is never in that loop again.

The superuser is a **bootstrap role, not an operator role**. Anything it has to
do routinely is a missing administrator capability, and should be reported as
one.

### What that means for this frontend

| | |
|---|---|
| `POST /organizations` | not called by this app, ever. Organizations come into existence through review |
| the `superuser` role in `permissions.ts` | stops being a placeholder. It is the role the dashboard renders under |
| the request form | behind sign-in. `POST /organizations/requests` requires a session — the requester has an account, just no building — so the public-site placement this section originally assumed is wrong |
| the review dashboard | a third surface. Not the resident panel, not the admin panel — panels are per building, and this is above buildings |

### What Core still owes

| | |
|---|---|
| how a superuser is **identified** | `super_user` is a table with one column and no relation to `users`. Nothing in a token or in `GET /auth/me` says the caller is one, so the frontend cannot decide whether to offer the dashboard at all |
| how the **first** superuser is created | out-of-band by definition. Say which way, so it is a documented step and not folklore |

The identification gap is the same shape as §1.1's `isAdmin`: the fact is
stored, and no endpoint reports it. Both should be answered by the same change
to `GET /auth/me`.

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
