# Integration status: frontend ↔ Core

What is wired today, endpoint by endpoint. A point-in-time reading — the
specification is `docs/BACKEND-CONTRACT.md`.

Read from source on 2026-08-29 against `origin/main` (`db14dbd`).

---

## 1. What Core serves

| Module | Endpoints |
|---|---|
| `auth` | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/account-erasure`, `GET /auth/me` |
| `organizations` | `GET /organizations`, `GET`/`PATCH /organizations/{id}`, `POST /organizations/{id}/units`, `PATCH`/`DELETE /units/{id}` |
| `memberships` | `POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |
| `invitations` | `POST`/`GET /organizations/{id}/invites`, `DELETE /invites/{id}`, `POST /invites/claim`, `GET /organizations/{id}/memberships` |
| `organization-requests` | `POST /organizations/requests`, `GET /organization-requests`, `PATCH /organization-requests/{id}` |

Plus `/health` and `/ready`. **Nothing else exists** — motions, proposals,
bylaws, notifications, search, settings and chat have no endpoints at all,
though the tables are modelled.

`GET /auth/me` answers the account and its complete access:

```
{ id, name, email, organizations: [
    { organizationId, organizationName, organizationAddress, isAdmin,
      memberships: [ { membershipId, unitRole, unit, unitId } ] } ] }
```

One entry per building, units grouped underneath, only memberships in force,
deterministic order. `POST /auth/register` deliberately still answers
`{id, email}`. Do not flatten the nesting — `BACKEND-CONTRACT.md` §1.1 says why.

### Stored but never served

| | Consequence |
|---|---|
| `first_name` / `last_name` | served to the caller as `name`; **absent from the membership serializer**, so the directory names neighbours by email |
| `super_users` | nothing reports superuser status, so §5's review dashboard cannot decide whether to render |
| voting weight | no column anywhere. The residents screen prints "—" rather than inventing a share |

---

## 2. What the frontend calls

Every row is a Route Handler that already calls the backend. There is no
per-endpoint opt-in, only `USE_MOCK_DATA`, so an unbuilt endpoint surfaces as a
`501` naming the method and path.

Legend: ✅ working · 🟡 working, upstream incomplete · ❌ upstream absent

| Caller | BFF handler | Core path | |
|---|---|---|---|
| `login` / `logout` (actions) | — | `POST /auth/login`, `/auth/logout` | ✅ |
| — | `upstreamAuth`, on demand | `POST /auth/refresh` | ✅ rotates, collapses concurrent spends, re-issues the cookie |
| — | — | `GET /auth/me` | ✅ read at login and again on every building or panel switch |
| `register` (action) | — | `POST /auth/register` | ✅ the account starts with no building |
| `claimInvite` (action) | — | `POST /invites/claim` | ✅ re-issues the session with what it granted |
| `getUnits` | `/api/residents` | `GET /organizations/{id}` + `/memberships` | 🟡 no weight, no name, no status |
| `createUnit` | `POST /api/residents` | `POST /organizations/{id}/units` | ✅ |
| `getUnit` | `/api/residents/{unitId}` | `GET /organizations/{id}` + `/memberships` + `/invites` | ✅ assembled; `GET /units/{id}` does not exist |
| `inviteResident` | `/api/residents/{unitId}/invites` | `POST /organizations/{id}/invites` | ✅ the only assignment path — see below |
| `revokeInvite` | `…/invites/{id}` | `DELETE /invites/{id}` | ✅ |
| `endMembership` | `…/memberships/{id}` | `PATCH /memberships/{id}` with `validTo` | ✅ the tenure ends, the row stays |
| `getSession` | `/api/session` | — | ✅ local, reads the cookie |
| everything governance-shaped | `/api/motions`, `/bylaws`, `/proposals`, `/notifications`, `/search`, `/settings`, `/chat`, `/dashboard` | — | ❌ no upstream at all |

`vote` sends `{choice, unitId}`: one ballot per unit, per §2.2 of the contract.
Holding two units in a building means casting two.

### Why assignment is an invitation

`POST /organizations/{id}/memberships` needs a **`userId`**, and the frontend
can never obtain one: no endpoint accepts an email and returns a user, and the
membership list serializes `userEmail` without the id. An administrator knows
the person by their address, so the invitation is the only path — and the
honest one, since somebody joining a building accepts rather than being placed.

Two things the backend should know:

1. **Nothing delivers the token.** Core has no mailer, so the claim credential
   comes back in the response body and the administrator passes it on by hand.
2. **The token is a bearer credential.** `claimInvite` looks the invite up by
   token hash alone and never compares the invited address with the caller's,
   so whoever opens the link joins the unit under whatever account they are
   signed into. The UI says so; the backend should close it.

---

## 3. Where this leaves the product

Identity is done. A real login resolves a name, a panel, a building and every
unit held in it; switching re-reads rights from Core; and an administrator can
run a building end to end — create a unit, invite someone, withdraw the
invitation, end a tenure — while the invited person accepts from `/welcome`.

What is missing is governance, not identity. Motions, proposals, bylaws and
notifications have no endpoints, so **that half of the product exists only in
the demo store**. `USE_MOCK_DATA=true` is how you see it.

---

## 4. What each side does next

### Core

| | | Effort |
|---|---|---|
| 1 | **Check the invited address on claim.** The link is a bearer credential today | small, and it is a real hole |
| 2 | Decide where **voting weight** lives. Nothing holds it, and the screen prints "—" | needs a product decision |
| 3 | Select `first_name`/`last_name` in the membership serializer | trivial |
| 4 | Report **superuser status** on `/auth/me` — §5's dashboard is blocked on it | small |
| 5 | Deliver invite tokens | medium, needs mail |
| 6 | `GET /units/{unitId}` — the read is missing while PATCH and DELETE exist | small |
| 7 | Confirm whether `unitId: null` is reachable on a membership; if not, narrow to a uuid | trivial |
| 8 | Motions — the centre of the product, entirely unbuilt | large |

Done: `GET /auth/me` returns the caller's access (PR #95), and the shape is
nested for the reason in `BACKEND-CONTRACT.md` §1.1.

### Frontend

| | | Effort |
|---|---|---|
| 1 | Superuser review dashboard and the request form (§5) | medium, blocked on Core reporting superuser status |
| 2 | Rate-limit the login Server Action | small, see `FRONTEND-REVIEW.md` §1.5 |
| 3 | Tests for `permissions.ts` and `types.ts` | small, needs a runner agreed |

Done: the refresh cycle, upstream logout, the removal of `AGORA_AUTH_BRIDGE`,
the session identity, unit creation, invitations, ending a tenure, and claiming.

### Both

Voting weight is the one neither side can settle alone. It is not a missing
column but an unanswered governance question — floor area, share of the
freehold, or one unit one vote — and wherever the answer lands it belongs in
the bylaws before it belongs in the schema. Until then the frontend refuses to
invent a number.
