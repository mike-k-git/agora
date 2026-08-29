# Frontend review: risks, gaps and leverage

A standing list. Findings are ranked by what they cost if left alone, not by
how hard they are to fix.

Written 2026-08-15 against `fix/components`. Anything marked **verified** was
reproduced or traced through the code; anything else is a judgement call.

---

## 1. Security and correctness

### 1.1 The fifteen-minute credential cliff — **fixed**

*Was:* the session cookie lives 8 hours, the Core access token inside it 15
minutes, and nothing renewed it. After fifteen minutes the app still looked
signed in and every data call failed, with no path back and no explanation.
`POST /auth/login` was already returning `refreshToken` and `refreshExpiresAt`
— the schema in `core-client.ts` silently dropped both.

*Now:* the whole bundle is stored in the session cookie.
`getUpstreamCredential` refreshes when the access token is within 30 seconds of
expiry, re-issues the cookie with the successor, and returns it. Route Handlers
never learn that any of it happened.

Two details that are load-bearing, so do not "simplify" them away:

- **Concurrent refreshes are collapsed** into one in-flight call keyed by the
  credential being spent. Core rotates credentials and treats a replay as
  grounds to revoke the entire family — without the guard, one page load firing
  four queries would sign the viewer out. Verified: four parallel requests on
  an expired credential produce exactly one `POST /auth/refresh`.
- **The 401 message no longer depends on whether a token was sent.** The guard
  used to read `status === 401 && accessToken`, so a request that went out
  unauthenticated (because the family had expired) fell through to Core's
  `"Not authenticated."`. It is now an explicit list of the routes that are
  *meant* to be called without a credential.

Remaining limitation, deliberately: the in-flight collapse is per Node process.
Several instances behind a load balancer can still race, and Core's replay
detection is the backstop — the consequence is a forced sign-in, not a wrong
answer. If the deployment ever scales out, this belongs in a shared store.

### 1.2 Sign-out does not revoke anything upstream — **fixed**

`logout()` now reads the refresh credential, calls `POST /auth/logout` to revoke
the family, then clears the cookie. Best-effort by design: the cookie is cleared
whether or not Core answers, because a viewer who cannot sign out because the
backend is down is worse off than one whose family outlives the click by a few
minutes.

This mattered more once 1.1 landed — before it, there was no stored refresh
credential to revoke. The two were fixed together for that reason.

### 1.3 `AGORA_AUTH_BRIDGE` privilege escalation — **removed**

The bridge matched a demo-store identity **by email** after a real Core login,
and `POST /auth/register` on Core is public and unverified. Against a fresh Core
database, registering a seeded demo address and signing in handed over that demo
account's memberships and administrator rights. Guessing an email is not
authorisation.

It was first contained — a production gate — and then deleted outright, which is
the only honest fix. Memberships now come from Core or they do not come at all.

The cost was that no Core login could reach the app at all, since Core reported
no memberships. That cost is paid off: §1.1 shipped, `/auth/me` states the
caller's access, and a real login resolves a panel and a building. An account
that genuinely belongs nowhere still lands on `routes.welcome`, which says so
and offers a way out — for a new account that is the right screen, not a
symptom.

**Anyone who wants a working app without a backend has `USE_MOCK_DATA=true`.**
That mode was always the right tool for it, and it needs no Core account.

### 1.4 Sessions cannot be revoked directly — **mostly closed**

*Was:* a self-contained signed JWT valid for a fixed eight hours, with no idle
timeout, no server-side record and no way to end one early.

*Now:* the cookie is still self-contained, but two things changed what that
costs.

**It rolls.** The lifetime is an *idle* window
(`AGORA_SESSION_IDLE_MINUTES`, default 60) that activity pushes forward, capped
by the refresh family's expiry. An abandoned machine signs itself out within the
hour; someone working is never interrupted. A fixed lifetime could not do both.

**It is no longer self-sufficient.** Every fifteen minutes the session must
spend a refresh credential, and Core can refuse. Revoking the family upstream
therefore ends a stolen session within one access-token lifetime, without this
app holding any session state.

What remains: no way for a viewer to *see* their own other sessions, or end one
from another device. That needs a server-side list and is a feature, not a gap.

### 1.5 No rate limiting anywhere — **verified, both sides**

Neither the Server Actions nor Core have any. `login` is a plain POST endpoint
reachable without a session, so password guessing is bounded only by network
speed. `register` is likewise open, which is how 1.3 becomes reachable.

Primarily Core's job (`@fastify/rate-limit`), but the Server Action is the
public surface and deserves a limit of its own.

### 1.6 What is already right

Worth recording so nobody "fixes" it:

- the Core token never reaches client JavaScript — httpOnly cookie, attached
  server-side in one place
- `getSessionSecret()` refuses the published dev secret in production
- `isAuthIdentity` rejects a session whose panel the account cannot use, or
  whose active building is outside that panel — a tampered cookie is a `401`,
  not a screen with mismatched rights
- developer hints are behind a build-time-inlined `NODE_ENV`, so they cannot
  leak from a production bundle
- the dev component gallery `notFound()`s in production
- `sameSite: "lax"` blocks cross-site state-changing POSTs to the BFF
- concurrent refreshes are collapsed, so a page firing several queries at once
  cannot trip Core's replay detection and sign the viewer out

---

## 2. Maintainability

### 2.1 Zero tests — **the largest single gap**

There is no test runner, no test file and no `test` script. The backend's
PR #90 ships roughly four thousand lines of tests for a comparable surface.

This matters most because of *what* is untested. The highest-risk logic here is
pure and cheap to test:

| Function | What a bug costs |
|---|---|
| `can` / `roleOf` in `permissions.ts` | wrong person acts |
| `isAuthIdentity` in `types.ts` | forged cookie accepted |
| `panelMemberships`, `activeMembership` | one building's data rendered under another |
| `toViewer` / `toScopedViewer` | scope widened silently |
| `fetchOrgUnits` in `core-residents.ts` | ended tenancies shown as current |

None of these need a DOM, a server, or a database. Vitest plus twenty test
cases would cover every leak-shaped mistake in the app.

> **Start here:** `permissions.ts` and `types.ts`. Both are pure, both are read
> by every request, and neither has changed shape in weeks.

### 2.2 The demo store is a second implementation

`src/lib/mock/store.ts` is ~1800 lines that re-implement the permission matrix
and the per-building scoping. Every behaviour change has to be made twice, and
the two paths can silently disagree.

**This is not hypothetical.** The residents list sorted differently in the two
modes until the shared `src/lib/api/ordering.ts` was extracted, and the
difference would only ever have shown up in the demo.

It earns its keep today — it is the only way to demo the product and the only
way to develop screens Core cannot serve. But it needs a retirement condition
written down, not a vague intention. Suggested: **delete each domain's
selectors in the same commit that wires that domain to Core.**

### 2.3 API types are hand-maintained, and Core publishes OpenAPI

`CLAUDE.md` describes `src/lib/api/types.ts` as generated. It is not — it is
written by hand and kept in sync by reading the other repository.

Core registers `@fastify/swagger` at `/documentation` with OpenAPI 3.1, and
every route already carries a zod schema, so the document is accurate rather
than aspirational.

> **Highest-leverage change in this document.** Generating client types from
> that document eliminates an entire class of bug — the one where two services
> stop agreeing and nobody notices until a field renders as `undefined`. It
> would have caught, at compile time, every mismatch in
> `docs/INTEGRATION-STATUS.md` §2.

### 2.4 No formatter

ESLint checks correctness, not layout. `src/lib/routes.ts` uses four-space
indentation and single quotes; everything else uses two and double. Nothing
flags it.

Prettier plus a `format:check` in `npm run check` costs one afternoon and ends
the category.

### 2.5 Documentation that has drifted

Both instances found so far were load-bearing — someone acted on them:

| Where | Says | Actually |
|---|---|---|
| `CLAUDE.md` | access control lives in `src/middleware.ts` | the file is `src/proxy.ts` (Next 16 renamed it); no `middleware.ts` exists |
| `CLAUDE.md` | the frontend is `agora-frontend/` | it is `core/frontend/` |
| `handler.ts` (fixed) | only two endpoints span buildings | eighteen do |
| `BACKEND-CONTRACT.md` (fixed) | `users` has no name column | `first_name` and `last_name` exist |

The third one cost a round trip with the backend author, who read it as
normative and argued from it. `CLAUDE.md` is outside this directory and cannot
be edited from here — **it needs fixing by hand.**

### 2.6 Dependency drift

`package.json` requires Node `>=24.18.0` but pins `@types/node` to `^20`. The
type definitions describe a runtime two majors behind the one the app runs on.

---

## 3. Features that are already unblocked

Work that needs no backend change — Core shipped it and the frontend has not
picked it up. Ordered by value per hour.

### 3.1 Invite claim — *small*

Core ships `POST /invites/claim` and `POST /organizations/{id}/invites`. The
registration form has an invite-code field that is **hard-coded to refuse**:

```ts
if (parsed.data.inviteCode) {
  return { ok: false, message: "Invite codes are not accepted yet…" };
}
```

Wiring it closes the dead end in `BACKEND-CONTRACT.md` §1.4 — today a new
account belongs to no building and can see nothing. This is the difference
between a product someone can join and one that needs an operator with SQL
access.

### 3.2 Building setup — *medium*

`POST /organizations/{id}/units`, `PATCH /units/{id}` and `DELETE /units/{id}`
all exist. There is no UI for any of them, so buildings are still populated by
hand against the database.

An administrator who cannot create their own units cannot onboard without us.

### 3.3 Organization onboarding — *medium*

`POST /organizations/requests` plus superuser review is shipped end to end on
Core. The frontend has no screen for either side, and
`BACKEND-CONTRACT.md` §5 still describes this as an open question — it is not
open any more, it is unimplemented here.

### 3.4 Resident management against real endpoints — *small, blocked*

`assignResident` and `removeResident` point at paths Core never built. See
`docs/INTEGRATION-STATUS.md` §2 — the blocker is a naming decision, not work.

---

## 4. What to do next

Done since this list was first written: the refresh cycle, upstream logout, and
the production gate on the auth bridge (1.1–1.3).

What is left, in order:

1. **Test `permissions.ts` and `types.ts`** (2.1). Now the top item. These are
   pure functions where a mistake is a data leak rather than a bug, and there
   is still no runner. *Needs a dependency — Vitest — so it needs agreeing
   first.*
2. **Generate API types from Core's OpenAPI document** (2.3). Removes a whole
   class of drift permanently and pays off more with every endpoint added.
   *Also a dependency (`openapi-typescript`).*
3. **Rate limit the login Server Action** (1.5), and ask Core for
   `@fastify/rate-limit`. Registration being open is what makes 1.3 reachable
   at all.
4. **Add Prettier** (2.4). One afternoon, ends a whole category of review
   comment.

Then the feature work in §3, which needs nothing from Core.
