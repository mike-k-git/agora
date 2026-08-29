# Integration status: frontend ↔ Core

What the backend serves today, what this app calls, and where the two do not
meet yet. A point-in-time reading, not a specification — the specification is
`docs/BACKEND-CONTRACT.md`.

Checked on 2026-08-29 against `origin/main` (`db14dbd`).

---

## 1. What Core has

### 1.1 On `main` today

Five modules. PR #90 merged (`eabaf27`) and PR #95 merged after it, so the
building, unit, membership and invitation surface is no longer a branch.

| Module | Endpoints |
|---|---|
| `auth` | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/account-erasure`, `GET /auth/me` |
| `organizations` | `GET /organizations`, `GET`/`PATCH /organizations/{id}`, `POST /organizations/{id}/units`, `PATCH`/`DELETE /units/{id}` |
| `memberships` | `POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |
| `invitations` | `POST`/`GET /organizations/{id}/invites`, `DELETE /invites/{id}`, `POST /invites/claim`, `GET /organizations/{id}/memberships` |
| `organization-requests` | `POST /organizations/requests`, `GET /organization-requests`, `PATCH /organization-requests/{id}` |

Plus `health.ts` (`/health`, `/ready`).

The schema is still broader than the API: `Notification`, `Proposal`, `Motion`,
`Clause`, `Attachment` and `SuperUser` are modelled and served by nothing. That
gap is still the shape of the project — **the data model is largely designed,
the API surface is being built out from the identity end** — but it is now a gap
about governance, not about who the viewer is.

### 1.2 What `GET /auth/me` now answers

PR #95 is the change this branch was written for. The endpoint returns the
account **and its complete access**:

```
{ id, name, email, organizations: [
    { organizationId, organizationName, organizationAddress, isAdmin,
      memberships: [ { membershipId, unitRole, unit, unitId } ] } ] }
```

One entry per building, with the units held in it grouped underneath.
`isAdmin` is an organization-level relation independent of units, only active
memberships are listed, and the ordering is deterministic. `POST /auth/register`
was deliberately left on `{id, email}`.

The nesting is not cosmetic — see `BACKEND-CONTRACT.md` §1.1 for why the flat
first draft was rejected, and do not flatten it back.

Three things about the rest of the surface are worth calling out because they
are easy to miss:

1. **The resident directory is `GET /organizations/{id}/memberships`**, and it
   lives in the *invitations* module, not memberships. `GET /organizations/{id}`
   returns units as `{id, name, number}` — a directory of *rooms*, not of
   people.
2. **`visibleWhere` already unions admin and resident standing.** In
   `organizations/repository.ts` an organization is visible when *either*
   `organizationAdmins` matches the user *or* a membership of theirs is in
   force. The endpoint just does not report which branch matched.
3. **Onboarding is a request/review flow.** `POST /organizations/requests`
   creates a request; a superuser approves it. The frontend implements none of
   this.

### 1.3 What is stored but never served

| Column | Consequence for the UI |
|---|---|
| `users.first_name` / `last_name` | **served on `/auth/me` as `name`.** Still absent from the membership serializer, so the resident directory names people by email |
| `super_users` rows | nothing reports superuser status, so the request-review dashboard cannot decide whether to render |
| voting weight | no column exists anywhere. The residents screen prints "—" rather than inventing a share |

`organization_admins` and `memberships.type` / `unit_id` used to be on this
list. They are served now, and the whole identity model rests on them.

---

## 2. What the frontend calls

Every row exists as a Route Handler and **already calls the backend** — there
is no per-endpoint opt-in, only `USE_MOCK_DATA`. An unbuilt endpoint therefore
surfaces as a `501` naming the method and path, in the app and in the logs.

Legend: ✅ wired and working · 🟡 wired, upstream incomplete · ❌ upstream absent

| Caller (`src/lib/api/client.ts`) | BFF handler | Core path | |
|---|---|---|---|
| `login` (Server Action) | — | `POST /auth/login` | ✅ |
| — | `upstreamAuth`, on demand | `POST /auth/refresh` | ✅ rotates, collapses concurrent spends, re-issues the cookie |
| `logout` (Server Action) | — | `POST /auth/logout` | ✅ revokes the family, best-effort |
| — | — | `GET /auth/me` | ✅ returns the account and every building it may act in; read again on each building and panel switch |
| `register` (Server Action) | — | `POST /auth/register` | ✅ creates an account with no membership; the welcome page claims an invitation into one |
| `claimInvite` (Server Action) | — | `POST /invites/claim` | ✅ re-issues the session with the building it granted |
| `getUnits` | `/api/residents` | `GET /organizations/{id}` + `/memberships` | 🟡 no weight, no name, no status |
| `getUnit` | `/api/residents/{unitId}` | `GET /organizations/{id}` + `/memberships` + `/invites` | ✅ assembled; `GET /units/{id}` does not exist |
| `inviteResident` | `/api/residents/{unitId}/invites` | `POST /organizations/{id}/invites` | ✅ the only path there is — see §2 |
| `revokeInvite` | `/api/residents/{unitId}/invites/{id}` | `DELETE /invites/{id}` | ✅ |
| `endMembership` | `/api/residents/{unitId}/memberships/{id}` | `PATCH /memberships/{id}` with `validTo` | ✅ the tenure ends, the row stays |
| `getSession` | `/api/session` | — | ✅ local, reads the cookie |
| `getDashboard` | `/api/dashboard` | `GET /dashboard` | ❌ |
| `getMotions` | `/api/motions` | `GET /motions?scope=` | ❌ |
| `getMotion` | `/api/motions/{id}` | `GET /motions/{id}` | ❌ |
| `createMotion` | `/api/motions` | `POST /motions` | ❌ |
| `vote` | `/api/motions/{id}/vote` | `POST /motions/{id}/vote` | ❌ sends `{choice, unitId}` — one ballot per unit, see §2.2 of the contract |
| `cancelMotion` | `/api/motions/{id}/cancel` | `POST /motions/{id}/cancel` | ❌ |
| `sealMotion` | `/api/motions/{id}/seal` | `POST /motions/{id}/seal` | ❌ |
| `getClauses` | `/api/bylaws` | `GET /bylaws?includeRepealed=` | ❌ |
| `getClause` | `/api/bylaws/{id}` | `GET /bylaws/{id}` | ❌ |
| `getClauseOptions` | `/api/bylaws/options` | `GET /bylaws/options?orgId=` | ❌ |
| `getProposals` | `/api/proposals` | `GET /proposals` | ❌ |
| `getProposal` | `/api/proposals/{id}` | `GET /proposals/{id}` | ❌ |
| `createProposal` | `/api/proposals` | `POST /proposals` | ❌ |
| `react` | `/api/proposals/{id}/react` | `POST /proposals/{id}/react` | ❌ |
| `archiveProposal` | `/api/proposals/{id}/archive` | `POST /proposals/{id}/archive` | ❌ |
| `getNotifications` | `/api/notifications` | `GET /notifications` | ❌ |
| `markNotificationsRead` | `/api/notifications` | `POST /notifications/read` | ❌ |
| `search` | `/api/search` | `GET /search?q=` | ❌ |
| `getSettings` / `updateProfile` | `/api/settings` | `GET`/`PATCH /settings` | ❌ |
| `ask` | `/api/chat` | `POST /chat` | ❌ |

### The naming mismatch nobody has resolved

Three resident-management calls were designed before PR #90 and point at paths
Core does not serve:

| Frontend expects | Core built |
|---|---|
| `PUT /units/{unitId}/{role}` with `{email}` | `POST /organizations/{id}/memberships` with `{userId, unitId, role}` |
| `DELETE /units/{unitId}/{role}` | `PATCH /memberships/{id}` with `{validTo}` |

Core's shape is the better one — ending a membership by setting `validTo`
preserves the record, and the frontend's `DELETE` would have destroyed it.
Removal is therefore repointed at `PATCH /memberships/{id}` and the question is
closed.

Assignment is not, and the reason is sharper than "a naming mismatch".
`POST /organizations/{id}/memberships` needs a **`userId`**, and **the frontend
can never obtain one**: no endpoint accepts an email and returns a user, and
`GET /organizations/{id}/memberships` — the only place a user appears in a
response — serializes `userEmail` and not the id. An administrator knows the
person by their address; there is no path from that address to the id the
endpoint wants.

So the assignment path is `POST /organizations/{id}/invites`, which takes the
email, the unit and the role, and answers with a one-time claim token. That is
the flow this app implements. It is also the honest one: a person is not
*placed* in a building by somebody else's click — they accept.

Two consequences the backend should know about:

1. **Nothing delivers the token.** Core has no mailer, so the claim credential
   is returned in the response body and the administrator passes it on by hand.
   Workable, and not where this should end up.
2. `POST /organizations/{id}/memberships` is, for now, an endpoint no client can
   call. Accepting an email there would change that; so would returning `userId`
   from the membership list, at the cost of making accounts enumerable to any
   administrator.

---

## 3. The gap that used to block everything, and what is left

`AuthIdentity.memberships` is the spine of this app: it decides which panels are
offered, which buildings the switcher lists, which building each request is
scoped to, and — through `isAdmin` — every capability check. For most of this
project's life Core could not supply it, so **every Core login landed on the
welcome page** and stayed there. There was no substitute: memberships come from
Core or the session has none.

That is now supplied. A real login resolves a panel, a building and a set of
units, the switcher has something to switch between, and the resident directory
— written and traced against a real Core without a single session ever reaching
it — is reachable for the first time. Treat surprises there as expected rather
than as regressions.

What is still missing is different in kind. It is not identity but governance:
motions, proposals, bylaws and notifications have no endpoints at all, and the
whole voting half of the product runs only in the demo store. `USE_MOCK_DATA=true`
remains the only way to see it, and it needs no backend.

---

## 4. What each side does next

### Core

| # | | Effort |
|---|---|---|
| ~~1~~ | ~~`GET /auth/me` returns the caller's memberships~~ | **done** — PR #95, and the shape is nested for the reason in `BACKEND-CONTRACT.md` §1.1 |
| 1b | **Check the invited address when an invitation is claimed.** `claimInvite` looks the invite up by token hash alone, so the link is a bearer credential: whoever opens it joins the unit under whatever account they are signed into | small, and it is a real hole |
| 2 | Decide where **voting weight** lives. Nothing anywhere holds it, and the residents screen prints "—" | needs a product decision first |
| 3 | Select `first_name`/`last_name` in the membership serializer, so the directory names neighbours rather than addressing them | trivial |
| 4 | `GET /units/{unitId}` — the read is missing while PATCH and DELETE exist | small |
| 5 | Make the assignment path usable by a client: accept an email on `POST /organizations/{id}/memberships`, or accept that invitations are the only path (§2) | small |
| 6 | Deliver invite tokens. Core mints a claim credential and nothing sends it, so an administrator passes it on by hand | medium — needs mail |
| 7 | Report **superuser status** on `/auth/me` — `BACKEND-CONTRACT.md` §5's dashboard cannot decide whether to render without it | small |
| 8 | Confirm whether `unitId: null` is reachable on a membership. If not, narrow the schema to a required uuid | trivial |
| 9 | Motions — the centre of the product, and entirely unbuilt | large |

### Frontend

| # | | Effort |
|---|---|---|
| ~~1~~ | ~~Consume `POST /auth/refresh`~~ | **done** — see `BACKEND-CONTRACT.md` §1.2 |
| ~~2~~ | ~~Call `POST /auth/logout` on sign-out~~ | **done** — §1.3 |
| ~~3~~ | ~~Wire `POST /invites/claim`~~ | **done** — the welcome page takes a code, and an invitation link fills it in |
| 4 | Repoint `assignResident` at `POST /organizations/{id}/invites` and `removeResident` at `PATCH /memberships/{id}` | small — see §2, the userId question is settled |
| 5 | The superuser review dashboard and the public request form (`BACKEND-CONTRACT.md` §5) | medium, blocked on Core reporting superuser status |
| 6 | Building setup UI — units are creatable upstream, no screen exists | medium |
| 7 | Unit detail assembled from the organization detail and the membership list, since `GET /units/{id}` does not exist | small |
| ~~7~~ | ~~Delete `AGORA_AUTH_BRIDGE`~~ | **done** — the mechanism is gone, not gated |

### Both, together

Voting weight is the one that cannot be solved by either side alone. It is not
a missing column — it is an unanswered governance question: is a vote weighted
by floor area, by share of the freehold, or is it one unit one vote? Whatever
the answer, it belongs in the bylaws and the schema has to follow it.

Until then the frontend refuses to invent a number, and the residents screen
shows "—" where a percentage would be.
