This file collects all contracts between front and backend.
The open questions need to be addressed before front or back engineers change anything

We will follow this template to create further contracts:

>### [SERVICE] [METHOD] [path]
>
>**Auth required**: yes/no — if yes, which check (valid access token / specific role)
>**Request**: query param
>**Request body**: exact field names, types, validation rules
>**Success response** (status code): exact field names and types
>**Error responses**: every status code, its trigger condition, and its body shape
>**Open questions / TODOs**: anything not yet decided by either side

---

### [CORE] [POST] [/login]

**Auth required**: no
**Request body**: { email: string, password: string }
**Success response**
(200): {
  accessToken: string,
  refreshToken: string,
  tokenType: "Bearer",
  expiresIn: int,
  refreshExpiresAt: string
}
**Error responses**:
(400): request body malformed (invalid email format, password outside 8–128
  characters, missing field)
(401): email or password incorrect — deliberately not distinguished, see note
  below

**Notes**:
- 401 intentionally does not distinguish "no such user" from "wrong password" —
  timing-safe by design (see password.ts verifyDummy). Frontend error handling
  must not attempt to infer which case occurred, and no future change should
  split this into two codes/messages.
- Token storage: accessToken and refreshToken are embedded directly in the
  same signed httpOnly cookie as AuthIdentity (session.ts's SignJWT payload
  extended with both token fields), rather than stored in a separate cookie.
  Chosen for simplicity — reuses the existing single-cookie mechanism rather
  than introducing a second cookie with its own lifecycle. Tradeoff accepted:
  every /refresh rotation re-signs and rewrites the full identity+token
  payload, not just the token — acceptable at this scale; revisit if cookie
  size or rewrite frequency ever becomes a real concern.

**TODOs**:
- Front will need a second request after login to load dashboard-ready
  identity/membership data [see contract `/me` below]
- Front needs to persist both accessToken and refreshToken (not just one token)
  for future requests

---

### [CORE] [GET] [/me]

**Auth required**: yes — valid access token
**Request body**: no body
**Success response**
(200): {
  id: string,
  name: string,
  email: string,
  memberships: [{
    orgId: string,
    orgName: string,
    orgAddress: string,
    isAdmin: boolean,
    unitRole: "OWNER" | "TENANT" | null,
    unit: string | null,
    unitId: string | null
  }]
}
**Error responses**:
(401): invalid or expired access token

**Frontend behavior on empty memberships**: show a "waiting for an admin"
stale page, gated by a single check at the point identity is established.
This can happen when the user is new and admin has not assigned any units for
this user yet.

**Open questions / TODOs**:
- `name`: backend's User model stores firstName/lastName separately, no single
  `name` field exists. Backend should concatenate server-side before responding
  (handle the case where one part is null) rather than pushing this formatting
  onto the frontend.
- `authProvider` / `twoFactorEnabled`: intentionally excluded from this contract.
  Not needed while login is email/password-only. Add back when OAuth/2FA work
  starts.

---

### Implementation note — how these two calls combine into one session

The frontend's session cookie holds a single `AuthIdentity` object (userId,
name, email, panel, activeOrgId, memberships) and signSession()/getSession()
— see `src/lib/auth/session.ts` and `src/lib/api/types.ts`  both need to be
extended to include accessToken and refreshToken alongside the existing identity
fields — a schema change to the signed payload, not just a new call site.

Concretely: `src/lib/auth/actions.ts`'s `login()` calls
`authProvider.login(email, password)` and expects back a ready-to-sign
`AuthIdentity` (or `null`) — it does not know or care whether that came from
one backend call or several, and it must not change.

The real `AuthProvider` implementation (replacing `mockAuthProvider` in
`src/lib/auth/provider.ts`) is therefore responsible for:
  1. Calling `POST /login` to get the token bundle.
  2. Calling `GET /me`, authenticated with the resulting accessToken, to get
     `{ id, name, email, memberships }`.
  3. If memberships is empty (new user, or invite not yet fulfilled) — redirect
     to a stale page reading "Waiting for admin to add your unit." From there
     the user can't see any other page a normal logged-in user would see.
     Otherwise (if memberships is not empty) — derive `panel` and `activeOrgId`
     from `memberships`, using the same fallback logic currently in
     `src/lib/mock/store.ts`'s `buildIdentity()` (prefer resident panel if
     usable, else admin; prefer first membership in the resulting panel's scope)
     — this logic should be ported into the real `AuthProvider`, not
     re-implemented from scratch.
  4. Returning one assembled `AuthIdentity` object combining all of the above.

`actions.ts` calls `signSession(identity)` on whatever `AuthProvider.login()`
returns and stores it in the cookie — it has no knowledge of tokens, and that
must remain true. The access/refresh tokens themselves still need to be
retained somewhere (likely inside the same cookie payload, alongside identity,
per `upstream.ts`'s existing comments about future bearer-token attachment) so
that `proxyJson()` can eventually attach them to backend-bound requests — exact
storage shape is a remaining open question, not yet decided by this contract.

---

### [CORE] [POST] [/refresh]

**Auth required**: no (the refresh token itself is the credential)
**Request body**: { refreshToken: string }
**Success response**
(200): same token bundle shape as /login (accessToken, refreshToken, tokenType,
       expiresIn, refreshExpiresAt) — refreshToken is a NEW value, replacing
       the one submitted (rotation)
**Error responses**:
(400): malformed refresh token
(401): invalid, expired, or already-rotated-out refresh token — the latter
       case (reuse of a stale token) triggers automatic revocation of the
       entire token family server-side, logged as a replay event

**Open questions / TODOs — none of this exists on the frontend yet**:
- No code currently decides *when* to call this endpoint. Two standard
  strategies exist: reactive (retry-after-401) or proactive (refresh shortly
  before the known expiry). Needs a decision — likely belongs in `client.ts`'s
  `request()` and `upstream.ts`'s `proxyJson()`, per that file's own comment
  flagging this as unbuilt.
- On a successful /refresh call, the new accessToken and refreshToken must be
  re-signed into the same session cookie as identity (per storage decision in
  /login's Notes) — i.e. a /refresh call requires calling signSession() again
  with the existing identity plus the new token values, not just updating a
  separate token store.
- Replay detection (401 + family revocation) means a refresh failure should
  probably force a full logout/re-login on the frontend, not just a silent
  retry — worth deciding explicitly rather than leaving default error handling
  to catch this ambiguously.

  ---

### [CORE] [POST] [/register]

**Auth required**: no
**Request body**: { email: string, password: string }
**Success response**
(201): { id: string, email: string }
**Error responses**:
(400): request body malformed
(409): account with this email already exists

**Notes**:
- Backend creates a User row. As a final step, checks Invite for rows matching
  this email — if found, creates the corresponding Membership row(s) immediately
  and consumes the matching invites
- Frontend, on success, immediately triggers the login flow using the same
  credentials (see Implementation note) rather than redirecting to a
  standalone /login page — avoids asking the user to retype their password.

### Implementation note — registration, login, and session assembly

Register and login are triggered back-to-back on the frontend to avoid asking
for credentials twice:

  0. `POST /register` succeeds (201, { id, email }). No tokens are returned —
     this call establishes no session by itself.
  1. Frontend immediately calls the same login flow described below, reusing
     the email/password already entered (not requiring the user to retype
     them) — i.e. `AuthProvider.login()` runs exactly as it would for a
     normal login, with no special-casing for "just registered."


----

### [CORE] [POST] [/logout]

**Auth required**: no (the refresh token itself is the credential being acted
on — same pattern as /refresh)
**Request body**: { refreshToken: string }
**Success response**
(204): no body
**Error responses**:
(400): malformed refresh token

**Notes**:
- Idempotent — logging out twice with the same (already-revoked) token does
  not error; it's a no-op the second time (per the route's own description).
- POST rather than DELETE: the resource being revoked isn't URL-addressable
  (identified only by the token itself), so it doesn't fit REST's usual
  DELETE-a-resource-by-URL shape. Deliberate choice, not an inconsistency.
- Revokes the entire refresh token family (see /refresh contract's notes on
  families) — not just the single token, though in the ordinary logout case
  there's normally only one active token in the family anyway.

**Frontend flow**:
  1. User triggers logout (button in app-header.tsx).
  2. Frontend reads the refreshToken out of the session cookie (via getSession()
     or equivalent — same cookie identity is read from, per /login's storage
     decision), then calls POST /logout with it.
  3. Calls POST /logout with that token.
  4. Regardless of response — clears the session cookie, clears TanStack
     Query's cache (queryClient.clear() — avoids leaking cached data to a
     different user logging in next on the same browser), and redirects to
     [home page — confirm final target: /home vs /login was raised earlier
     as an open product decision, not yet settled].

**Open questions**:
- Should a failed /logout call (network error, 400) still proceed to clear
  the local session and redirect? Recommend yes — a user should always be
  able to leave their logged-in state locally even if server-side revocation
  fails, though this does mean the refresh token could remain valid
  server-side in a rare failure case. Worth explicit sign-off rather than
  defaulting silently either way.


----

### [CORE] [GET] [/bylaws]

**Auth required**: yes - backend will need to decode this auth to find out what
  org_id(s) it needs to use to list the bylaws
**Request**: query param `includeRepealed: "true" | "false"` (default false if
  omitted — confirm this default is enforced by backend, not just by the
  frontend always sending it explicitly)
**Request body**: no
**Success response**
(200): ClauseSummary[]  — array, one entry per clause visible to the viewer's org
[
  {
    id: string,
    org: { id: string, name: string },
    clauseNumber: string,
    title: string,
    text: string,
    status: "active" | "superseded" | "repealed",
    lastAmendedAt: string | null,
    sourceMotion: { id: string, title: string } | null,
    pendingAmendment: {
      motionId: string,
      motionTitle: string,
      kind: "amend" | "repeal",
      proposedText: string,
      effectiveAt: string,
      motionStatus: MotionStatus
    } | null
  },
  ...
]

**Error responses**:
(400): includeRepealed query param present but not "true" or "false"
(401): invalid or expired access token

**Scope**: aggregate-capable — if the viewer's session has selected "all
buildings," results span every organization the viewer belongs to, each
item's `org` field identifying which one it's from. Backend must derive this
set from the access token / session, never from a client-supplied org id.

**TODOs**:
- Backend need to combine multiple information to be able to answer this to
  frontend:
  - bylaw details (list of clauses)
  - For each clause, find
    - the motion that might be currently changing the clause
    - the last motion that updated the clause
  - an interpretation if the motion is currently open or not.
- Backend needs query logic joining Clause with Motion to populate sourceMotion
  (most recent motion that produced the current clause version — likely
  Clause.createdByMotionId) and pendingAmendment (an open/in-flight motion
  targeting this clause via Motion.clauseId, if any — needs a defined rule for
  "which motion counts as the pending one" if more than one could theoretically
  target the same clause at once).
