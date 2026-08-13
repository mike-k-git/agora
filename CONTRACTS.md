# Agora — Frontend/Backend Contracts

This file collects all contracts between frontend and backend.
**Open questions must be addressed before frontend or backend engineers change anything.**
Paths are as the backend registers them. nginx serves Core under `api/core`, so a browser calls `/api/core/auth/login`.

## Template

```
### [SERVICE] [METHOD] [path]

**Auth required**: yes/no — if yes, which check (valid access token / specific role)
**Request**: query params, if any
**Request body**: exact field names, types, validation rules
**Success response** (status code): exact field names and types
**Error responses**: every status code, its trigger condition, and its body shape
**Open questions / TODOs**: anything not yet decided by either side
```

---

## Auth

### [CORE] [POST] `/auth/login`

**Auth required**: no

**Request body**:
```json
{ "email": "string", "password": "string" }
```

**Success response (200)**:
```json
{
  "accessToken": "string",
  "refreshToken": "string",
  "tokenType": "Bearer",
  "expiresIn": "int",
  "refreshExpiresAt": "string"
}
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Request body malformed (invalid email format, password outside 8–128 characters, missing field) |
| 401 | Email or password incorrect — deliberately not distinguished, see note below |

**Notes**:
- 401 intentionally does **not** distinguish "no such user" from "wrong password" — timing-safe by design (see `password.ts`'s `verifyDummy`). Frontend error handling must not attempt to infer which case occurred, and no future change should split this into two codes/messages.
- **Token storage**: `accessToken` and `refreshToken` are embedded directly in the same signed httpOnly cookie as `AuthIdentity` (`session.ts`'s `SignJWT` payload extended with both token fields), rather than stored in a separate cookie. Chosen for simplicity — reuses the existing single-cookie mechanism rather than introducing a second cookie with its own lifecycle. Tradeoff accepted: every `/auth/refresh` rotation re-signs and rewrites the full identity+token payload, not just the token — acceptable at this scale; revisit if cookie size or rewrite frequency ever becomes a real concern.

**TODOs**:
- [ ] Frontend needs a second request after login to load dashboard-ready identity/membership data — see `/auth/me` below.
- [ ] Frontend needs to persist **both** `accessToken` and `refreshToken` (not just one token) for future requests.

---

### [CORE] [GET] `/auth/me`

**Auth required**: yes — valid access token

**Request body**: none

**Success response (200)**:
```json
{
  "id": "string",
  "name": "string",
  "email": "string",
  "memberships": [
    {
      "orgId": "string",
      "orgName": "string",
      "orgAddress": "string",
      "isAdmin": "boolean",
      "unitRole": "OWNER | TENANT | null",
      "unit": "string | null",
      "unitId": "string | null"
    }
  ]
}
```

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid or expired access token |

**Frontend behavior on empty memberships**: show a "waiting for an admin" stale page, gated by a single check at the point identity is established. This can happen when the user is new and the admin has not assigned any units for this user yet.

**Open questions / TODOs**:
- [ ] `name`: backend's `User` model stores `firstName`/`lastName` separately; no single `name` field exists. Backend should concatenate server-side before responding (handle the case where one part is null) rather than pushing this formatting onto the frontend.
- [ ] `authProvider` / `twoFactorEnabled`: intentionally excluded from this contract. Not needed while login is email/password-only. Add back when OAuth/2FA work starts.

---

### Implementation note — how `/auth/login` and `/auth/me` combine into one session

The frontend's session cookie holds a single `AuthIdentity` object (`userId`, `name`, `email`, `panel`, `activeOrgId`, `memberships`). `signSession()`/`getSession()` — see `src/lib/auth/session.ts` and `src/lib/api/types.ts` — both need to be extended to include `accessToken` and `refreshToken` alongside the existing identity fields — a schema change to the signed payload, not just a new call site.

Concretely: `src/lib/auth/actions.ts`'s `login()` calls `authProvider.login(email, password)` and expects back a ready-to-sign `AuthIdentity` (or `null`) — it does not know or care whether that came from one backend call or several, and it must not change.

The real `AuthProvider` implementation (replacing `mockAuthProvider` in `src/lib/auth/provider.ts`) is therefore responsible for:

1. Calling `POST /login` to get the token bundle.
2. Calling `GET /me`, authenticated with the resulting `accessToken`, to get `{ id, name, email, memberships }`.
3. If `memberships` is empty (new user, or invite not yet fulfilled) — redirect to a stale page reading "Waiting for admin to add your unit." From there the user can't see any other page a normal logged-in user would see. Otherwise (if `memberships` is not empty) — derive `panel` and `activeOrgId` from `memberships`, using the same fallback logic currently in `src/lib/mock/store.ts`'s `buildIdentity()` (prefer resident panel if usable, else admin; prefer first membership in the resulting panel's scope) — this logic should be **ported** into the real `AuthProvider`, not re-implemented from scratch.
4. Returning one assembled `AuthIdentity` object combining all of the above.

`actions.ts` calls `signSession(identity)` on whatever `AuthProvider.login()` returns and stores it in the cookie — it has no knowledge of tokens, and that must remain true. The access/refresh tokens themselves still need to be retained somewhere (likely inside the same cookie payload, alongside identity, per `upstream.ts`'s existing comments about future bearer-token attachment) so that `proxyJson()` can eventually attach them to backend-bound requests.

---

### [CORE] [POST] `/auth/refresh`

**Auth required**: no (the refresh token itself is the credential)

**Request body**:
```json
{ "refreshToken": "string" }
```

**Success response (200)**: same token bundle shape as `/auth/login` (`accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `refreshExpiresAt`) — `refreshToken` is a **new** value, replacing the one submitted (rotation).

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed refresh token |
| 401 | Invalid, expired, or already-rotated-out refresh token — the latter case (reuse of a stale token) triggers automatic revocation of the entire token family server-side, logged as a replay event |

**Open questions / TODOs — none of this exists on the frontend yet**:
- [ ] No code currently decides *when* to call this endpoint. Two standard strategies exist: reactive (retry-after-401) or proactive (refresh shortly before the known expiry). Needs a decision — likely belongs in `client.ts`'s `request()` and `upstream.ts`'s `proxyJson()`, per that file's own comment flagging this as unbuilt.
- [ ] On a successful `/auth/refresh` call, the new `accessToken` and `refreshToken` must be re-signed into the same session cookie as identity (per storage decision in `/auth/login`'s Notes) — i.e. a `/auth/refresh` call requires calling `signSession()` again with the existing identity plus the new token values, not just updating a separate token store.
- [ ] Replay detection (401 + family revocation) means a refresh failure should probably force a full logout/re-login on the frontend, not just a silent retry — worth deciding explicitly rather than leaving default error handling to catch this ambiguously.

---

### [CORE] [POST] `/auth/register`

**Auth required**: no

**Request body**:
```json
{ "email": "string", "password": "string" }
```

**Success response (201)**:
```json
{ "id": "string", "email": "string" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Request body malformed |
| 409 | Account with this email already exists |

**Notes**:
- Backend creates a `User` row. The implemented route describes itself as creating "a Core user without creating memberships or starting a session" (`core/backend/src/modules/auth/routes.ts:105`), so nothing consumes `Invite` rows on this path today. Core side decides whether the contract or the route states the intent.
- Frontend, on success, immediately triggers the login flow using the same credentials (see Implementation note below) rather than redirecting to a standalone `/login` page — avoids asking the user to retype their password.

**Implementation note — registration, login, and session assembly**:

Register and login are triggered back-to-back on the frontend to avoid asking for credentials twice:

0. `POST /register` succeeds (201, `{ id, email }`). No tokens are returned — this call establishes no session by itself.
1. Frontend immediately calls the same login flow described above, reusing the email/password already entered (not requiring the user to retype them) — i.e. `AuthProvider.login()` runs exactly as it would for a normal login, with no special-casing for "just registered."

---

### [CORE] [POST] `/auth/logout`

**Auth required**: no (the refresh token itself is the credential being acted on — same pattern as `/auth/refresh`)

**Request body**:
```json
{ "refreshToken": "string" }
```

**Success response (204)**: no body

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed refresh token |

**Notes**:
- Idempotent — logging out twice with the same (already-revoked) token does not error; it's a no-op the second time (per the route's own description).
- POST rather than DELETE: the resource being revoked isn't URL-addressable (identified only by the token itself), so it doesn't fit REST's usual DELETE-a-resource-by-URL shape. Deliberate choice, not an inconsistency.
- Revokes the entire refresh token family (see `/auth/refresh` contract's notes on families) — not just the single token, though in the ordinary logout case there's normally only one active token in the family anyway.

**Frontend flow**:
1. User triggers logout (button in `app-header.tsx`).
2. Frontend reads the `refreshToken` out of the session cookie (via `getSession()` or equivalent — same cookie identity is read from, per `/auth/login`'s storage decision).
3. Calls `POST /logout` with that token.
4. Regardless of response — clears the session cookie, clears TanStack Query's cache (`queryClient.clear()` — avoids leaking cached data to a different user logging in next on the same browser), and redirects to **[home page — confirm final target: `/home` vs `/login`, open product decision, not yet settled]**.

**Open questions**:
- [ ] Should a failed `/auth/logout` call (network error, 400) still proceed to clear the local session and redirect? Recommend yes — a user should always be able to leave their logged-in state locally even if server-side revocation fails, though this does mean the refresh token could remain valid server-side in a rare failure case. Worth explicit sign-off rather than defaulting silently either way.

---

## Bylaws

### [CORE] [GET] `/bylaws`

**Auth required**: yes — backend decodes the access token to determine which `org_id(s)` to scope the query to

**Request**: query param `includeRepealed: "true" | "false"` (default `false` if omitted — confirm this default is enforced by backend, not just by the frontend always sending it explicitly)

**Request body**: none

**Success response (200)**: `ClauseSummary[]` — one entry per clause visible to the viewer's org(s)

```json
[
  {
    "id": "string",
    "org": { "id": "string", "name": "string" },
    "clauseNumber": "string",
    "title": "string",
    "text": "string",
    "status": "active | superseded | repealed",
    "lastAmendedAt": "string | null",
    "sourceMotion": { "id": "string", "title": "string" } | null,
    "pendingAmendment": {
      "motionId": "string",
      "motionTitle": "string",
      "kind": "amend | repeal",
      "proposedText": "string",
      "effectiveAt": "string",
      "motionStatus": "MotionStatus"
    } | null
  }
]
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | `includeRepealed` query param present but not `"true"` or `"false"` |
| 401 | Invalid or expired access token |

**Scope**: aggregate-capable — if the viewer's session has selected "all buildings," results span every organization the viewer belongs to, each item's `org` field identifying which one it's from. Backend must derive this set from the access token / session, **never** from a client-supplied org id.

**TODOs**:
- [ ] Backend needs query logic joining `Clause` with `Motion` (both already exist in Core's schema) to populate `sourceMotion` (most recent motion that produced the current clause version — likely `Clause.createdByMotionId`) and `pendingAmendment` (an open/in-flight motion targeting this clause via `Motion.clauseId`, if any — needs a defined rule for "which motion counts as the pending one" if more than one could theoretically target the same clause at once).

---
---
---

> ######################################################
>
> **Status: under review — see notes below, not finalized.**
>
> ######################################################

## Organization

### [CORE] [GET] `/organization`

**Reconsidered**: `Organization` currently has only `id`/`name`/timestamps — everything already returned by `/auth/me` per membership (`orgName`, `orgAddress`). A settings page can likely render entirely from session data (already available client-side via `useAuth()`) without a dedicated fetch. **Recommend deferring this GET contract** until `Organization` gains fields `/auth/me` doesn't already carry (e.g. address, once that gap is resolved) — building it now would just duplicate data already available.

**Auth required (if built)**: yes — any authenticated member of the org (admin or resident), **not** admin-only — residents also need org name/address for building-switcher UI etc.

**Scope**: single-org — derived from session's `activeOrgId`, never a path param.

**Open questions / TODOs**:
- [ ] `Organization` model has no address field. Bylaws/`/auth/me` contracts both expect `orgAddress`. Needs a decision: add address to `Organization`, or drop the field from frontend expectations.

---

### [CORE] [PATCH] `/organization`

**Auth required**: yes — admin of the active org only

**Request body**:
```json
{ "name": "string (optional)" }
```
(Only field currently available to edit, pending the address-field decision above.)

**Success response (200)**:
```json
{ "id": "string", "name": "string", "createdAt": "string" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an admin of this org |

**Open questions / TODOs**:
- [ ] Same address-field dependency as `GET /organization` above.

---

## Units

### [CORE] [GET] `/units`

**Auth required**: yes — admin of the active org

**Request body**: none

**Scope**: single-org, derived from session

**Success response (200)**: `UnitSummary[]`

```json
[
  {
    "id": "string",
    "unitNumber": "string",
    "ownerName": "string | null",
    "tenantName": "string | null",
    "status": "active | inactive",
    "votingWeight": "number"
  }
]
```

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an admin |

**Open questions / TODOs**:
- [ ] `status` (active/inactive) and `votingWeight` — **neither exists** on the `Unit` model in the current schema (`Unit` has only `id`, `organizationId`, `name`, `number`, timestamps). Need real decisions:
  - `status`: derive from something (e.g. has an active `Membership`?) or add an explicit column?
  - `votingWeight`: Core owns it. The voting engine receives a roster it did not author and holds no rule about weight. `roster_entry.weight` is a copy frozen when Core opens a motion, sent in that command. The open question is where Core keeps the value: an explicit `Unit` column, or a derivation such as ownership share.
- [ ] `ownerName`/`tenantName`: derived by joining `Unit` → `Membership` → `User`, filtered by `Membership.type`. Needs the same `unitRole` derivation logic already specified for `/auth/me`'s `memberships` field — should reuse, not reimplement.
- [ ] Should this support pagination? Not addressed; likely fine to defer given expected org sizes, but worth an explicit "not needed for MVP" note rather than silence.

---

### [CORE] [GET] `/units/:unitId`

**Auth required**: yes — admin of the active org, OR the resident who owns this exact unit (self-view) — needs explicit confirmation this dual-access rule is correct before building

**Request body**: none

**Success response (200)**: `UnitDetail` = `UnitSummary` &
```json
{
  "isOwnUnit": "boolean",
  "participation": []
}
```
(`participation` is **empty** for this milestone; motion/vote-derived, out of scope while "nothing is voteable yet.")

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is neither an admin of this org nor associated with this unit |
| 404 | Unit does not exist, or exists in a different org than the viewer's |

**Open questions / TODOs**:
- [ ] Same `status`/`votingWeight` gaps as the list endpoint above.
- [ ] `participation` deliberately stubbed empty for this milestone; revisit once motions/voting contracts exist.

---

### [CORE] [POST] `/units`

**Auth required**: yes — admin of the active org

**Request body**:
```json
{ "name": "string (optional)", "number": "string" }
```

**Success response (201)**:
```json
{ "id": "string", "name": "string | null", "number": "string" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an admin |

**Open questions / TODOs**:
- [ ] Is `number` required to be unique within an org? Not enforced by any constraint currently visible in the schema — worth confirming intent before deciding whether to add a DB-level unique constraint.

---

### [CORE] [PATCH] `/units/:unitId`

**Auth required**: yes — admin of the active org

**Request body**:
```json
{ "name": "string (optional)", "number": "string (optional)" }
```

**Success response (200)**:
```json
{ "id": "string", "name": "string | null", "number": "string" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an admin of this unit's org |
| 404 | Unit does not exist |

**Open questions / TODOs**: none beyond what's already listed for `POST /units`.

---

### [CORE] [DELETE] `/units/:unitId`

**Auth required**: yes — admin of the active org

**Request body**: none

**Success response (204)**: no body

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an admin of this unit's org |
| 404 | Unit does not exist |
| 409 | Unit has active memberships — see open question below |

**Open questions / TODOs**:
- [ ] Can a unit with active memberships (owner/tenant assigned) be deleted at all, or must memberships be removed first? **Recommend blocking deletion (409)** rather than cascading — silently orphaning/deleting a user's membership as a side effect of an unrelated admin action seems like the wrong default. Needs team sign-off.

---

### [CORE] [PUT] `/units/:unitId/:role`

`role` = `"owner" | "tenant"`

**Auth required**: yes — admin of the active org

**Request body**:
```json
{ "email": "string" }
```

**Success response (200)**: `UnitDetail` (same shape as `GET /units/:unitId`)

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input / invalid role value |
| 401 | Invalid/expired token |
| 403 | Caller is not an admin |
| 404 | Unit does not exist, or no `User` exists with that email — see open question below |

**Open questions / TODOs**:
- [ ] If no `User` exists with the given email yet, does this behave like the invite flow (create an `Invite` row) or fail outright (404/422, admin must wait for the person to register first)? This looks like the **same reconciliation mechanism** as the invite contract, just admin-triggered directly against a known unit rather than via general org invite — should very likely reuse that exact mechanism rather than being a second, separate implementation. Needs explicit confirmation these are meant to be the same underlying process.
- [ ] Can a unit have both an owner **and** a tenant simultaneously (two separate `Membership` rows, different `type` values)? Schema allows it structurally; worth confirming it's intentional product behavior, not just a schema possibility nobody decided on.

---

### [CORE] [DELETE] `/units/:unitId/:role`

**Auth required**: yes — admin of the active org

**Request body**: none

**Success response (200)**: `UnitDetail` (same shape, with that role now cleared)

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an admin |
| 404 | Unit does not exist, or has no membership of that role currently |

**Open questions / TODOs**: none beyond `PUT`'s above.

---

## Proposals

### [CORE] [GET] `/proposals`

**Auth required**: yes — any authenticated org member

**Request**: query param `status: "open" | "archived"`

**Scope**: aggregate-capable (same pattern as bylaws — spans every org in the viewer's panel scope if "all buildings" selected)

**Success response (200)**: `Proposal[]` — matches existing frontend type directly, since `Proposal`/`ProposalReaction` already exist cleanly in Core's schema

```json
[
  {
    "id": "string",
    "org": { "id": "string", "name": "string" },
    "title": "string",
    "body": "string",
    "status": "open | archived",
    "submittedByUnit": "string",
    "createdAt": "string",
    "upCount": "number",
    "downCount": "number",
    "myReaction": "up | down | null",
    "archiveReason": "string | null",
    "archivedAt": "string | null"
  }
]
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | `status` param missing or invalid |
| 401 | Invalid/expired token |

**Open questions / TODOs**:
- [ ] `submittedByUnit` — derived via `Proposal.submittedByMembershipId` → `Membership` → `Unit.number`, needs confirming that join path.
- [ ] `upCount`/`downCount`/`myReaction` — aggregated from `ProposalReaction`; needs confirming the aggregation query (count where `reaction=true` vs `false`, plus a separate lookup for the viewer's own row).
- [ ] This milestone doesn't mention creating/reacting to proposals, only "seeing" them — confirm whether `POST /proposals` and `POST .../react` are in scope now or deferred; if deferred, this GET-only contract may be enough for the milestone as stated.

---

## Motions

### [CORE] [GET] `/motions`

**Auth required**: yes — any authenticated org member

**Request**: query param `scope: "active" | "past"`

**Success response (200)**: `MotionSummary[]` — **read-only** for this milestone. No vote/cancel/seal actions in scope ("nothing is voteable yet").

```json
[
  {
    "id": "string",
    "org": { "id": "string", "name": "string" },
    "title": "string",
    "motionType": "TENANT_VOTING | OWNER_VOTING",
    "status": "MotionStatus",
    "quorumThreshold": "number",
    "opensAt": "string",
    "closesAt": "string",
    "isEligible": "boolean",
    "myVote": null
  }
]
```
(`myVote` is always `null` this milestone — no voting exists yet.)

**Error responses**:
| Code | Condition |
|---|---|
| 400 | `scope` param missing or invalid |
| 401 | Invalid/expired token |

**Open questions / TODOs**:
- [ ] `Motion` exists in Core's schema — confirms this is a pure Core read, no VMS call needed for the milestone's read-only scope.
- [ ] `isEligible` — Core owns eligibility. The field answers from Core's own data, with no call to the voting engine: the engine receives the eligible unit set when Core opens a motion and never decides it. Core has no eligibility rule yet, so **omit the field or hardcode `true`** for this milestone, flagged as temporary.
- [ ] Confirm this endpoint is genuinely out of scope for vote/cancel/seal in this milestone (per "nothing is voteable yet") — if so, don't build those route handlers yet even if `routes.ts`-style scaffolding tempts adding them early.

---

## Deferred / out of scope for this milestone

### Org + admin bootstrapping

Superuser-driven org/admin creation has no real consumer in this milestone's UI (no superuser-facing screen is being built). Organizations and their first admin will be created directly via seed data / manual DB insert for the evaluation, rather than building live superuser auth + a creation endpoint.

`SuperUser` model currently has only an `id` field — no email, no password, no link to `User`. Revisit as a real endpoint only if an actual superuser-facing interface becomes part of a future milestone.

### "Ask to participate" flow

Milestone wording mentions a user being able to "ask to participate in organization" — this describes a **self-service join request** (user-initiated, admin approves), which is a different flow from the admin-initiated invite process already contracted above. Not yet reconciled with the existing `Invite` model (no request/approval state modeled). **To be raised with the team** — may be loose wording for the existing admin-invite flow, or may be a genuinely separate feature needed for this milestone.
