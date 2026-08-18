# Integration status: frontend ↔ Core

What the backend serves today, what this app calls, and where the two do not
meet yet. A point-in-time reading, not a specification — the specification is
`docs/BACKEND-CONTRACT.md`.

Checked on 2026-08-15 against `origin/main` (`c46569d`) and
`origin/feat/organizations-memberships-schema` (PR #90, `bebb95c`).

---

## 1. What Core has

### 1.1 On `main` today

Auth and health. Nothing else.

```
core/backend/src/modules/
├── auth/       register, login, refresh, logout, me
└── health.ts   /health, /ready
```

The schema, however, is already broad: `main` carries models for
`Organization`, `Unit`, `Invite`, `OrganizationAdmin`, `Membership`,
`Notification`, `Proposal`, `Motion`, `Clause`, `Attachment`, `SuperUser` — and
the enums `MotionStatus`, `VoteType`, `ClauseStatus`, `ProposalStatus`. Tables
without endpoints.

That gap is the shape of the whole project right now: **the data model is
largely designed, the API surface is not.**

### 1.2 What PR #90 adds

Four new modules, ~8100 lines, of which roughly half are tests.

| Module | Endpoints |
|---|---|
| `organizations` | `GET /organizations`, `GET`/`PATCH /organizations/{id}`, `POST /organizations/{id}/units`, `PATCH`/`DELETE /units/{id}` |
| `memberships` | `POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |
| `invitations` | `POST`/`GET /organizations/{id}/invites`, `DELETE /invites/{id}`, `POST /invites/claim`, `GET /organizations/{id}/memberships` |
| `organization-requests` | `POST /organizations/requests`, `GET /organization-requests`, `PATCH /organization-requests/{id}` |

Schema additions: three enums (`MembershipType`, `InviteStatus`,
`OrganizationRequestStatus`), one model (`OrganizationRequest`), and
`Organization.address`.

**The auth module is byte-identical to `main`.** `GET /auth/me` still answers
`{id, email}`.

Three things are worth calling out because they are easy to miss:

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
| `users.first_name` / `last_name` | every screen that names a person shows an email instead |
| `organization_admins` rows | the frontend cannot learn which buildings the viewer administers |
| `memberships.type`, `unit_id` | the frontend cannot learn the viewer's own unit or role |

None of these need a migration. They need a serializer that selects them.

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
| — | — | `GET /auth/me` | 🟡 returns `{id, email}` only |
| `register` (Server Action) | — | `POST /auth/register` | 🟡 creates an account with no membership. Invite claim exists upstream, not wired |
| `getUnits` | `/api/residents` | `GET /organizations/{id}` + `/memberships` | 🟡 no weight, no name, no status |
| `getUnit` | `/api/residents/{unitId}` | `GET /units/{unitId}` | ❌ only PATCH/DELETE exist |
| `assignResident` | `/api/residents/{unitId}/{role}` | `PUT /units/{unitId}/{role}` | ❌ Core uses `POST /organizations/{id}/memberships` |
| `removeResident` | `/api/residents/{unitId}/{role}` | `DELETE /units/{unitId}/{role}` | ❌ Core uses `PATCH /memberships/{id}` |
| `getSession` | `/api/session` | — | ✅ local, reads the cookie |
| `getDashboard` | `/api/dashboard` | `GET /dashboard` | ❌ |
| `getMotions` | `/api/motions` | `GET /motions?scope=` | ❌ |
| `getMotion` | `/api/motions/{id}` | `GET /motions/{id}` | ❌ |
| `createMotion` | `/api/motions` | `POST /motions` | ❌ |
| `vote` | `/api/motions/{id}/vote` | `POST /motions/{id}/vote` | ❌ |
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
preserves the record, and the frontend's `DELETE` would have destroyed it. But
it needs a **`userId`**, and the frontend only ever has an email, because
assigning by email is what an administrator can actually do. Either Core
accepts an email and resolves it (inviting when there is no account, per
`docs/BACKEND-CONTRACT.md` §2.1), or the frontend needs a user lookup endpoint
— which is its own privacy question.

**Recommendation: Core resolves the email.** `POST /invites` already does
exactly this for an unknown address; making the membership endpoint accept the
same input removes a lookup endpoint that would otherwise let any administrator
enumerate accounts.

---

## 3. Why nothing works end to end yet

Everything above rests on one gap.

`AuthIdentity.memberships` is the spine of this app: it decides which panels
are offered, which buildings the switcher lists, which building each request is
scoped to, and — through `isAdmin` — every capability check. Core cannot supply
it. There is no substitute: memberships come from Core or the session has
none.

**So every Core login lands on the welcome page** (`routes.welcome`), which
says the account is not part of a building yet. The resident directory was built
and verified against a real Core, and no session can reach it. The plumbing is
proven; the identity is missing.

To see the app in motion meanwhile, use `USE_MOCK_DATA=true` — that mode has
always been the one for it and needs no backend at all.

`docs/BACKEND-CONTRACT.md` §1.1 has the field list. The short version: none of
it needs a migration, and Core already computes the admin/resident union in
`visibleWhere`.

---

## 4. What each side does next

### Core

| # | | Effort |
|---|---|---|
| 1 | `GET /auth/me` returns `memberships[]` — one row per building with `isAdmin`, `unitRole`, `unit`, `unitId`, plus the user's name. Or the same fields on `GET /organizations` | small — data is stored, the union is already computed |
| 2 | Decide where **voting weight** lives. Nothing anywhere holds it, and the residents screen currently prints "—" | needs a product decision first |
| 3 | Select `first_name`/`last_name` in the membership serializer | trivial |
| 4 | `GET /units/{unitId}` — the read is missing while PATCH and DELETE exist | small |
| 5 | Accept an email on the membership-assignment endpoint | small |
| 6 | Report **superuser status** — `BACKEND-CONTRACT.md` §5's dashboard cannot decide whether to render without it. Same change as #1 | small |
| 7 | Motions — the centre of the product, and entirely unbuilt | large |

### Frontend

| # | | Effort |
|---|---|---|
| ~~1~~ | ~~Consume `POST /auth/refresh`~~ | **done** — see `BACKEND-CONTRACT.md` §1.2 |
| ~~2~~ | ~~Call `POST /auth/logout` on sign-out~~ | **done** — §1.3 |
| 3 | Wire `POST /invites/claim` into registration. The form currently refuses invite codes; Core now accepts them | small, and it closes §1.4's dead end |
| 4 | Repoint `assignResident` / `removeResident` at Core's membership endpoints | small, blocked on §2's naming decision |
| 5 | The superuser review dashboard and the public request form (`BACKEND-CONTRACT.md` §5) | medium, blocked on Core reporting superuser status |
| 6 | Building setup UI — units are creatable upstream, no screen exists | medium |
| ~~7~~ | ~~Delete `AGORA_AUTH_BRIDGE`~~ | **done** — the mechanism is gone, not gated |

### Both, together

Voting weight is the one that cannot be solved by either side alone. It is not
a missing column — it is an unanswered governance question: is a vote weighted
by floor area, by share of the freehold, or is it one unit one vote? Whatever
the answer, it belongs in the bylaws and the schema has to follow it.

Until then the frontend refuses to invent a number, and the residents screen
shows "—" where a percentage would be.
