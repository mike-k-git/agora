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
  "name": "string | null",
  "email": "string",
  "organizations": [
    {
      "organizationId": "string",
      "organizationName": "string | null",
      "organizationAddress": "string | null",
      "isAdmin": "boolean",
      "memberships": [
        {
          "membershipId": "string",
          "unitRole": "OWNER | TENANT",
          "unit": "string | null",
          "unitId": "string | null"
        }
      ]
    }
  ]
}
```

`organizations[]` contains one entry per organization in which the user has
current access. `isAdmin` is an organization-level administrator relation and
is independent from the nested unit memberships. `memberships[]` contains
every current membership for that organization; each membership has exactly
one role, either `OWNER` or `TENANT`. A user may therefore administer one
organization, own multiple units in another, and be a tenant in additional
units in that same organization. An administrator with no unit membership has
an empty nested `memberships` array.

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid or expired access token |

**Frontend behavior on empty organizations**: show a "waiting for an admin" stale page, gated by a single check at the point identity is established. This can happen when the user is new and the admin has not assigned any units for this user yet.

**Open questions / TODOs**:
- [ ] `name`: backend's `User` model stores `firstName`/`lastName` separately; no single `name` field exists. Backend should concatenate server-side before responding (handle the case where one part is null) rather than pushing this formatting onto the frontend.
- [ ] `authProvider` / `twoFactorEnabled`: intentionally excluded from this contract. Not needed while login is email/password-only. Add back when OAuth/2FA work starts.

---

### [CORE] [POST] `/auth/account-erasure`

**Auth required**: yes — valid Core access token; the token subject is the only account that can be erased

**Request body**:
```json
{ "password": "string" }
```

The body is strict and accepts no account identifier or additional fields. The
password must be a well-formed Unicode string between 8 and 128 characters,
preserved exactly without trimming or normalization.

**Success response (204)**: no body; `Cache-Control: no-store`

Core commits the account pseudonymization and durable VMS erasure enqueue
before returning. A successful response confirms that the Core transaction and
queue write committed; it does not mean that VMS has already converged.

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Request body malformed, password outside 8–128 characters, or an unknown field is present |
| 401 | Invalid or expired access token: `{ "detail": "Not authenticated." }` with the normal bearer challenge; valid token with a wrong, missing, or no longer usable password: `{ "detail": "Account erasure could not be authorized." }` without a bearer challenge |
| 503 | Core lifecycle lock or statement timeout; `{ "detail": "The request could not be completed. Please retry." }` |

Erasure is irreversible. Core retains the pseudonymous account ID and
governance history, rejects the former access token after commit, deletes all
refresh credentials, and does not provide an administrative erasure variant.
The separate VMS consumer contract is tracked under issue #81.

**Open questions / TODOs**: none for the Core HTTP slice.

---

### Implementation note — how `/auth/login` and `/auth/me` combine into one session

The frontend's session cookie holds a single `AuthIdentity` object (`userId`, `name`, `email`, `panel`, `activeOrgId`, `organizations`). `signSession()`/`getSession()` — see `src/lib/auth/session.ts` and `src/lib/api/types.ts` — both need to be extended to include `accessToken` and `refreshToken` alongside the existing identity fields — a schema change to the signed payload, not just a new call site.

Concretely: `src/lib/auth/actions.ts`'s `login()` calls `authProvider.login(email, password)` and expects back a ready-to-sign `AuthIdentity` (or `null`) — it does not know or care whether that came from one backend call or several, and it must not change.

The real `AuthProvider` implementation (replacing `mockAuthProvider` in `src/lib/auth/provider.ts`) is therefore responsible for:

1. Calling `POST /login` to get the token bundle.
2. Calling `GET /me`, authenticated with the resulting `accessToken`, to get `{ id, name, email, organizations }`.
3. If `organizations` is empty (new user, or invite not yet fulfilled) — redirect to a stale page reading "Waiting for admin to add your unit." From there the user can't see any other page a normal logged-in user would see. Otherwise (if `organizations` is not empty) — derive `panel` and `activeOrgId` from `organizations`, using the same fallback logic currently in `src/lib/mock/store.ts`'s `buildIdentity()` (prefer resident panel if usable, else admin; prefer the first organization in the resulting panel's scope) — this logic should be **ported** into the real `AuthProvider`, not re-implemented from scratch.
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

## Organizations

### [CORE] [GET] `/organizations`

**Auth required**: yes — any authenticated user

**Request body**: none

**Success response (200)**: `Organization[]` — the organizations where the user is an active member or an administrator (building switcher)
```json
[{ "id": "string", "name": "string | null", "address": "string | null" }]
```

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |

**Notes**:
- The earlier session-scoped `GET /organization` draft is superseded. Backend routes are org-scoped by path; the frontend picks `organizationId` from the session's `activeOrgId`.
- The address open question is **resolved**: the `Organization` model carries `address` since the M1 schema.

---

### [CORE] [GET] `/organizations/:organizationId`

**Auth required**: yes — active member or administrator of the organization

**Request body**: none

**Success response (200)**: the organization with its unit directory
```json
{
  "id": "string",
  "name": "string | null",
  "address": "string | null",
  "units": [{ "id": "string", "name": "string | null", "number": "string | null" }]
}
```

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 404 | Organization does not exist, or the user is not an active member or administrator |

---

### [CORE] [PATCH] `/organizations/:organizationId`

**Auth required**: yes — administrator of the organization

**Request body**: at least one of
```json
{ "name": "string", "address": "string | null" }
```

**Success response (200)**: `Organization`
```json
{ "id": "string", "name": "string | null", "address": "string | null" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input or empty body |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization does not exist |

**Notes**:
- The earlier `PATCH /organization` draft (name only, no path param) is superseded. Address editing ships with M1.

---

## Units

Unit reads are nested in `GET /organizations/:organizationId` (above). The following endpoints mutate the unit list.

### [CORE] [POST] `/organizations/:organizationId/units`

**Auth required**: yes — administrator of the organization

**Request body**:
```json
{ "number": "string", "name": "string (optional)" }
```
(`number` is unique within the organization.)

**Success response (201)**: `Unit`
```json
{ "id": "string", "name": "string | null", "number": "string | null" }
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization does not exist |
| 409 | Unit number already exists in the organization |

---

### [CORE] [PATCH] `/units/:unitId`

**Auth required**: yes — administrator of the unit's organization

**Request body**: at least one of
```json
{ "number": "string", "name": "string" }
```

**Success response (200)**: `Unit`

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input or empty body |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Unit does not exist |
| 409 | New number collides with another unit in the organization |

---

### [CORE] [DELETE] `/units/:unitId`

**Auth required**: yes — administrator of the unit's organization

**Request body**: none

**Success response (204)**: no body

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Unit does not exist |
| 409 | Unit is referenced by a membership or invite — deletion is blocked, not cascading |

**Notes**:
- The earlier "can a unit with active memberships be deleted?" question is answered: **blocked with 409**, matching the recommendation.
- The earlier draft read shapes (`ownerName`, `tenantName`, `status`, `votingWeight`) are **not implemented**. Status and voting weight remain open questions for roster work; Core owns weight and eligibility.
- The email-based role assignment drafts (`PUT /units/:unitId/:role`, `DELETE /units/:unitId/:role`) are **superseded** by the userId-based Memberships section below. The "does assignment reuse the invite flow?" question is answered: no — assignment requires an existing account; the invite flow covers unregistered users.

---

## Invitations

### [CORE] [POST] `/organizations/:organizationId/invites`

**Auth required**: yes — administrator of the organization

**Request body**:
```json
{ "email": "string", "unitId": "string", "role": "OWNER | TENANT" }
```
(`email` is trimmed and lowercased; `unitId` must belong to the organization.)

**Success response (201)**: `Invite` plus the one-time claim token
```json
{
  "id": "string",
  "email": "string",
  "organizationId": "string",
  "unitId": "string",
  "role": "OWNER | TENANT",
  "status": "PENDING",
  "expiresAt": "string",
  "createdAt": "string | null",
  "claimToken": "string"
}
```
(`claimToken` is a 43-character unpadded base64url credential delivered out of band to the invitee.)

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization does not exist, or the unit does not belong to it (foreign units are indistinguishable) |
| 409 | A pending invite already exists for this email in the organization |

---

### [CORE] [GET] `/organizations/:organizationId/invites`

**Auth required**: yes — administrator of the organization

**Success response (200)**: `Invite[]` — `claimToken` is never included

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization does not exist |

---

### [CORE] [DELETE] `/invites/:inviteId`

**Auth required**: yes — administrator of the invite's organization

**Success response (204)**: no body. Idempotent — revoking an already-revoked invite still returns 204.

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Invite does not exist |
| 409 | Invite was already claimed — a claimed invite cannot be revoked |

---

### [CORE] [POST] `/invites/claim`

**Auth required**: yes — any authenticated user (the invitee)

**Request body**:
```json
{ "token": "string" }
```

**Success response (200)**: `Membership`
```json
{
  "id": "string",
  "unitId": "string | null",
  "unitNumber": "string | null",
  "userEmail": "string | null",
  "type": "OWNER | TENANT",
  "validFrom": "string | null",
  "validTo": "string | null",
  "createdAt": "string | null"
}
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed token, or unknown or unusable token (same detail for all) |
| 401 | Invalid/expired token |
| 409 | The claiming user already holds an active membership for this unit |

**Notes**:
- Registration creates no membership. The invite claim is the only path by which a registered user becomes a member of an organization unit.

---

## Memberships

### [CORE] [GET] `/organizations/:organizationId/memberships`

**Auth required**: yes — administrator of the organization

**Success response (200)**: `Membership[]` — same shape as the invite-claim response above

**Error responses**:
| Code | Condition |
|---|---|
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization does not exist |

---

### [CORE] [POST] `/organizations/:organizationId/memberships`

**Auth required**: yes — administrator of the organization

**Request body**:
```json
{ "userId": "string", "unitId": "string", "role": "OWNER | TENANT" }
```

**Success response (201)**: `Membership`

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Organization, unit, or user does not exist, or the unit does not belong to the organization |
| 409 | The user already holds an active membership for this unit |

**Notes**:
- Assignment is by **existing account** (`userId`). It is not the invite flow: an unregistered person must first register and then be invited.
- An ended membership (see `PATCH /memberships/:membershipId` with `validTo`) frees the unit for a new assignment.

---

### [CORE] [PATCH] `/memberships/:membershipId`

**Auth required**: yes — administrator of the membership's organization

**Request body**: at least one of
```json
{ "role": "OWNER | TENANT", "validTo": "string (ISO datetime)" }
```

**Success response (200)**: `Membership`

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input or empty body |
| 401 | Invalid/expired token |
| 403 | Caller is not an administrator |
| 404 | Membership does not exist |
| 409 | The change conflicts with an active membership of the user for the same unit |

---

## Organization requests

In-band onboarding: any user can request an organization; a superuser approves or rejects it. Approval creates the organization and makes the requester its first administrator in one transaction.

### [CORE] [POST] `/organizations/requests`

**Auth required**: yes — any authenticated user

**Request body**:
```json
{ "name": "string", "address": "string (optional)" }
```

**Success response (201)**: `OrganizationRequest`
```json
{
  "id": "string",
  "requesterUserId": "string",
  "organizationName": "string",
  "address": "string | null",
  "status": "PENDING",
  "reviewedByUserId": "string | null",
  "reviewedAt": "string | null",
  "rejectionReason": "string | null",
  "createdAt": "string",
  "updatedAt": "string"
}
```

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input |
| 401 | Invalid/expired token |
| 409 | The user already has a pending request |

---

### [CORE] [GET] `/organization-requests`

**Auth required**: yes — superuser only

**Request**: query `status`: `PENDING | APPROVED | REJECTED` (default `PENDING`)

**Success response (200)**: `OrganizationRequest[]`

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Unknown status value |
| 401 | Invalid/expired token |
| 403 | Caller is not a superuser |

---

### [CORE] [PATCH] `/organization-requests/:requestId`

**Auth required**: yes — superuser only

**Request body**:
```json
{ "status": "APPROVED | REJECTED", "rejectionReason": "string (required for REJECTED)" }
```

**Success response (200)**: `OrganizationRequest` — status updated, `reviewedByUserId`/`reviewedAt` set

**Error responses**:
| Code | Condition |
|---|---|
| 400 | Malformed input, or rejection without a reason |
| 401 | Invalid/expired token |
| 403 | Caller is not a superuser |
| 404 | Request does not exist |
| 409 | Request was already reviewed |

**Notes**:
- Approval and first-admin assignment happen in one transaction; the reviewer is upserted into the `super_user` table as a platform operator. Superusers are identified by configuration (`SUPERUSER_USER_IDS`), not by a Core account role.
- After a review, the requester may submit a new request.
```json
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

**Resolved** — superseded by the in-band organization-request flow in this document. Any user can submit a request; a superuser approves it and the organization plus first administrator are created in one transaction. Superusers are identified by configuration (`SUPERUSER_USER_IDS`); the `super_user` table records reviewers as platform operators and has no UI yet.

### "Ask to participate" flow

**Resolved** — the milestone wording maps to the organization-request flow above (user-initiated request, superuser approval), which is distinct from the admin-initiated invite flow. No separate "ask to participate" mechanism is needed.
