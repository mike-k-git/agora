# How this frontend is put together

Orientation for anyone opening `core/frontend` for the first time, and a
reference for anyone who has been away from it for a month.

Read the first two sections before writing code. The rest is lookup.

---

## 1. The one thing that surprises people

**This is not a Next.js app that talks to an API. It is a Next.js app that
*is* an API.**

Everything under `src/app/api/**` is a Backend-for-Frontend. The browser only
ever calls this origin. It never sees the Core backend and never holds a Core
token. Where it names a building, the server checks that name against the session.

```
browser  ──fetch("/api/motions")──▶  Route Handler        ──▶  Core backend
                                     src/app/api/**            (Fastify)
   ▲                                       │
   │                                       ├─ reads the session cookie
   └──────────── JSON ─────────────────────┤  (who, which panel, which building)
                                           ├─ decides what that means
                                           └─ attaches the Core bearer token
```

Three consequences worth internalising:

1. **No CORS, no cross-site cookies, no token in client JavaScript.** The Core
   access token lives inside this app's own httpOnly cookie
   (`src/lib/auth/session.ts`) and is attached server-side.
2. **The session lives here, not in Core.** Core holds a JWT and nothing else —
   it cannot tell which panel the viewer is standing in. Anything that depends
   on "which hat is the viewer wearing" is decided in a Route Handler.
   `src/app/api/units/route.ts` is the worked example.
3. **Swapping the data source is one environment variable.** `USE_MOCK_DATA`
   picks between the in-memory demo store and the real backend, and it is the
   *only* switch — there is no per-endpoint opt-in.
4. **We build for the live path first.** A feature is written against the real
   Core route, so it works the moment that route exists. The demo store is a
   showroom: it follows Core's shape and never leads it.

---

## 2. Frontend Structure

```
src/
├── app/                    Next.js App Router
│   ├── (marketing)/        Public pages. Server components — 'use client' is banned here
│   ├── (app)/              The signed-in product. Server `page.tsx` prefetches initial queries
│   │                       into TanStack Query and renders a sibling `*-screen.tsx` client
│   │                       component (SSR.md)
│   ├── (design-system)/    Component gallery at /components, served in production too (#406)
│   ├── join/               Invite-claim entry point (link fragment or pasted code)
│   ├── welcome/            Signed in, but part of no building yet
│   └── api/                THE BFF. One Route Handler per endpoint
│
├── proxy.ts                Access control at the edge. (Next 16's renamed middleware)
│
├── components/
│   ├── ui/                 shadcn primitives. Do not hand-write an equivalent
│   ├── layout/             Shell, header, providers
│   ├── sidebar/            Navigation, building switcher, panel switcher
│   └── <domain>/           auth/, bylaws/, legal/, motions/, notifications/, organization/,
│                           proposals/, receipt/, settings/, units/
│
├── config/nav.ts           Navigation is generated from here, never written in JSX
├── context/auth-context.tsx  Session → panel, active building, role. Client side
│
└── lib/
    ├── api/
    │   ├── types.ts        THE wire contract. Every payload shape
    │   ├── client.ts       Browser → /api/**. Every call the UI can make
    │   ├── handler.ts      withSession / withScope. Wraps every Route Handler
    │   ├── upstream.ts     BFF → Core. proxyJson, error translation
    │   ├── same-origin.ts  Origin check for mutating /api/* requests
    │   ├── motions.ts      Gateway: every motion operation, Core or demo store, one mapper
    │   ├── motion-cache.ts What a motion write makes stale, and when to read back
    │   ├── motion-render.ts Server-render read for /motions/{id} without refreshing session
    │   ├── motion-result.ts Gateway for sealed results, receipt units and receipt downloads
    │   ├── ballots.ts      Ballot cast/withdraw gateway + ballot-pass guard
    │   ├── ballot-pass.ts  Ten-minute signed httpOnly ballot pass cookie
    │   ├── ballot-client.ts Browser helper for ballot submission and pass expiry
    │   ├── notifications.ts Gateway for paginated notifications and batched reads
    │   ├── profile.ts      Profile read/update gateway
    │   ├── reads.ts        Shared server reads used by Route Handlers and SSR prefetch
    │   ├── render.ts       prefetchForRender / readForRender under withRenderCredential
    │   ├── unit-cache.ts   What a resident change makes stale
    │   ├── core-units.ts   Adapter: Core's organization/membership/invite reads → units
    │   ├── ordering.ts     Cross-building sorting, shared by both data paths
    │   └── data-mode.ts    The USE_MOCK_DATA switch
    │
    ├── auth/
    │   ├── session.ts      The session cookie: sign, read, clear, refresh the credential
    │   ├── secret.ts       Cookie name, TTL, signing secret. Edge-runtime safe
    │   ├── provider.ts     Who decides whether a password is right, and what a session carries
    │   ├── identity.ts     selectScope: which panel and which building, shared by both providers
    │   ├── core-client.ts  Core auth: login, register, refresh, logout, me, claim, erasure
    │   ├── actions.ts      Server Actions: login, register, logout, claim, switches, requests
    │   ├── client-actions.ts Client wrappers around Server Actions
    │   ├── safe-action.ts  Error boundary for Server Actions
    │   ├── schemas.ts      Auth form validation schemas
    │   ├── redirect.ts     Same-origin post-login redirect validation
    │   ├── account-erasure.ts Account erasure helper
    │   ├── organization-requests.ts Building request helpers
    │   ├── viewer.ts       Session → Viewer / ScopedViewer for one request
    │   └── permissions.ts  THE capability matrix. Server and client read the same one
    │
    ├── ballot-memory.ts    Tab-local sessionStorage confirmation of own open ballots
    ├── demo-only.ts        Paths hidden against Core (bylaws, proposals, chat, search)
    ├── design-tokens.ts    Colour tokens and contrast pairs checked against globals.css
    ├── i18n/               en, de, ru dictionaries and which one a request gets. No UI string in JSX
    ├── invites.ts          Invite link/code parsing
    ├── legal.ts            Markdown legal documents (privacy policy, terms of service)
    ├── metadata.ts         Request-aware absolute URLs for metadata, sitemap and robots
    ├── mock/               The demo store: seed.ts (fixtures) + store.ts (selectors)
    ├── notifications/      Client read-queue batching and list-view helpers
    ├── receipt/            Offline and on-chain receipt verification for /verify
    ├── schemas/            zod: forms, Core DTOs, UI models and their mappers
    └── routes.ts           Every path in the app. No string literal paths in JSX
```

---

## 3. The lifecycle of one request

Follow `/motions` from click to pixel. Every screen works this way.

| # | Where | What happens |
|---|---|---|
| 1 | `src/proxy.ts` | Runs before anything. Verifies the cookie, redirects if absent, refuses admin-panel paths to a resident session |
| 2 | `src/app/(app)/layout.tsx` | Server component. Reads the session again and hands it to `<Providers>` — so no client render ever happens without an identity |
| 3 | `src/app/(app)/motions/page.tsx` → `motions-screen.tsx` | Server `page.tsx` prefetches the first page into `RenderedQueries`; `'use client'` `motions-screen.tsx` reads `useInfiniteQuery` on `queryKeys.motions(orgId, scope)` |
| 4 | `src/lib/api/client.ts` | `api.getMotionPage(query)` → `fetch("/api/motions?organizationId=…&scope=…")` |
| 5 | `src/app/api/motions/route.ts` | `withScope(...)`: resolves the session into a `ScopedViewer`, validates the query |
| 6 | `src/lib/api/motions.ts` | Checks the building, then asks the demo store if `USE_MOCK_DATA=true`, otherwise Core through `proxyJson` |
| 7 | `src/lib/schemas/motion-draft.ts` | Either answer is parsed as Core's DTO and mapped to the `MotionView` the screen reads |
| 8 | `src/lib/api/handler.ts` | Wraps the result in JSON, converts `ApiError` into `{ detail }`, catches anything unexpected |

**Nothing downstream of step 6 can tell which source ran.** That is why a new
domain gets a schema and a mapper first: the demo store cannot show a field Core
does not send. Older domains still return their API-facing shape straight from
the store, and move to this pattern when they get their Core contract.

### The two wrappers

Every Route Handler is wrapped in exactly one of these:

- **`withScope`** — the viewer may be looking at *all* their buildings. Most
  handlers use it. The building switcher offers "all buildings" to anyone with
  more than one, so every list it can be pointed at spans them.
- **`withSession`** — meaningless without exactly one building, such as chat. It
  refuses the aggregate scope with `409`.

**A `ScopedViewer` is not a licence to read everything.** Its `role` is the
*panel's* coarse role — in the aggregate scope `roleOf` sees no membership and
answers `"admin"` for the admin panel. Rights are held per building, so a
handler needing a capability resolves it against each membership:
`readableBuildings` in `core-units.ts` for a list, `membershipFor` in
`viewer.ts` when the request names one building. Checking `viewer.role` once
would wave through buildings where the account administers nothing.

---

## 4. The access model, in one page

Two orthogonal ideas that are easy to conflate.

### Panels

`resident` and `admin`. **The same person switches between them.** Not a role,
not a tier — a hat.

The part that trips everyone up: **an administrator cannot vote, create a
proposal, or react to one.** Not because they lack the right, but because those
belong to the resident panel. Running a vote and taking part in it are separate
jobs, and the record has to say which hat was on.

### Per-building rights

Administrator rights are held **per building**. Admin of one building is an
ordinary resident in every other. That is why:

- `OrgMembership` carries `isAdmin`, not the account
- `Viewer` (one building) has a concrete `role`
- `ScopedViewer` (many buildings) does **not** — it has `memberships[]`

### Where each check lives

| Layer | File | What it decides |
|---|---|---|
| Edge | `src/proxy.ts` | Can this session load this URL at all. Did a write to `/api/*` come from our own pages |
| Route Handler | `src/lib/auth/permissions.ts` via `can()` | Can this viewer perform this operation, in this building |
| UI | `useCan()` in `src/context/auth-context.tsx` | Should this button render |

The UI check is **cosmetic**. It mirrors the same matrix so the screen does not
offer what the server would refuse, but the server never trusts it.

---

## 5. Conventions that are enforced

Breaking these is a review comment, not a preference.

| Rule | Why |
|---|---|
| `(marketing)/` is server-only — no `'use client'` | Public pages must render without JS and without a session |
| `(app)/` gets data only through TanStack Query | One cache, one set of loading/error states, one invalidation story |
| Paths come from `src/lib/routes.ts` | A renamed route is one edit, not a grep |
| Navigation is generated from `src/config/nav.ts` | The sidebar cannot drift from the panel model |
| UI strings come from `useT()` in a client component and `await getT()` on the server | One process serves many people, so a language is never held in a module-level constant |
| A new Core contract gets a schema and a mapper in `src/lib/schemas/`, with tests | Screens read the UI model, so a Core change is one edit, and a mismatch fails at the parse. Older shapes are in `src/lib/api/types.ts` |
| UI primitives come from `src/components/ui/` (shadcn) | Write your own only when no analogue exists |
| `any` is banned, TypeScript is strict | |
| Every fetch and Server Action handles its errors | An unhandled rejection becomes a blank screen |
| Forms are react-hook-form + a zod resolver from `src/lib/schemas/` | |

### Every screen needs four states

`loading` / `empty` / `error` / `content`. `src/components/states.tsx` has
`LoadingState`, `EmptyState` and `ErrorState` — use them rather than inventing
a spinner. `src/app/(app)/units/units-screen.tsx` is the canonical example.

---


### Languages

English, German and Russian. Each request gets its language in this order: the saved choice, the browser's `Accept-Language`, then English. A language we do not have is skipped.

- `en.ts` is the shape. `de.ts` and `ru.ts` are typed against it, so a missing key does not compile.
- A language is a new dictionary, a line in `locales.ts` and `dictionaries.ts`, and a translation of each file in `content/legal/`. The tests fail until the keys, placeholders and legal versions match.
- The root layout reads the request, so every page is rendered per request.
- Code outside a render uses `browserT()` in the browser, which reads `<html lang>`.
- Server code writes English. `translateServerMessage` translates it, and Core's sentences, once at the BFF boundary. An unknown sentence stays English.
- English legal text is the original. Translations carry a notice that says so.

## 6. Errors, and who each message is for

`src/lib/api/upstream.ts` is worth reading in full once. It distinguishes cases
that all look like "it broke" but call for different people:

| Situation | Status | What the user is told |
|---|---|---|
| Nothing listening at the backend address | `503` | "cannot reach its backend right now — usually temporary" |
| Backend up, route not built | `501` | says so plainly, so nobody debugs working code |
| Backend refused with `{detail}` | passthrough | the backend's own sentence and its HTTP status, except on sign-in routes |
| Backend refused without `{detail}` | passthrough | a sentence about what to do, not which layer failed |
| A motion write whose outcome is unknown: no answer, another 5xx, or an unreadable success | `504` | "could not confirm". The screen reads the motion back and sends nothing again |
| Core's own `503` on a write | `503` | Core's sentence. A refusal, so it is safe to try again |
| The WAF refused the request (a `403` that is not JSON) | `403` | which kinds of text to remove |
| Token rejected, or the session can no longer act | `401` | "Your session has expired. Sign in again." |

Two audiences, told different things. The user gets no hostnames, no variable
names, no stack traces. **In development only**, `withDeveloperHint` appends
the actionable detail — `NODE_ENV` is inlined at build time, so in a production
bundle those branches collapse and cannot leak.

Route-not-found is distinguished from record-not-found by the error envelope:
every real endpoint answers `{detail}`, a framework's own 404 does not.

**A write is never sent twice, by anything.** Not by the BFF, and not by a double
click: `MotionDraftForm` holds one write at a time, because the button turns off
only after a render. A replay could overwrite a colleague's newer save, and a
second create is a second draft nobody can tell apart.

### The credential cycle, which is invisible on purpose

Two clocks run at different speeds: the session survives up to an idle hour,
the Core access token inside it **15 minutes**. Nothing in a Route Handler deals
with the difference.

`upstreamAuth` → `getUpstreamCredential` refreshes when the access token is
within 30 seconds of expiring: it spends the refresh credential, re-issues the
session cookie with the successor, and returns the new token. A handler only
ever sees a credential that works, or `null`.

Two things there are load-bearing:

- **Refresh credentials rotate, and Core revokes the whole family on a replay.**
  Concurrent refreshes are therefore collapsed into one in-flight call keyed by
  the credential being spent. Remove that guard and a page firing four queries
  at once signs the viewer out. A request that left the browser with the old
  cookie and arrives after the refresh finished gets the successor too, for 60
  seconds (`recentSuccessors`), instead of spending the old credential again.
  Sign-out drops that family's successors and marks its refresh credentials
  signed out for 20 minutes (`signedOut`). `issueSession` checks the mark after its
  last `await`, right before it writes the cookie, so nothing already under way
  writes the session back: a refresh whose answer arrives late, a successor from
  the grace path, a renewal, an action that changes the identity. An old cookie of
  that session gets no credential here, even if Core missed the sign-out.
- **Only Route Handlers and Server Actions may set cookies.** That is why the
  refresh lives on this path and not in a Server Component; a page render
  cannot re-issue the cookie and would throw. A render that reads Core takes
  `peekLiveAccessToken`, which never refreshes, and leaves the read to the
  browser when the token has less than a minute left (`SSR.md`).

Signing out revokes the family upstream before clearing the cookie — best
effort, because the cookie must be cleared even when Core is unreachable.

### How long a session lasts

Two limits, and the earlier one wins. Neither is a fixed lifetime from login,
because a fixed lifetime is wrong in both directions at once — long enough that
an abandoned laptop stays signed in, short enough to interrupt someone
mid-sentence.

| Limit | Value | Who decides |
|---|---|---|
| **idle window** | `AGORA_SESSION_IDLE_MINUTES`, default 60 | this app — it is a product decision |
| **absolute ceiling** | `refreshExpiresAt`, 30 days today | **Core**, stated on every login and refresh |

The ceiling is deliberately *not* an environment variable here. Core already
says when the refresh family dies, and a second copy of that number would be a
second source of truth about when a session ends — one that drifts silently the
day either side changes.

The idle window slides. `touchSession` in `withSession`/`withScope` re-issues
the cookie once a session is past halfway through its window, so an
authenticated API call is what counts as "still working". Every screen fetches
through TanStack Query, so anyone doing anything produces several a minute,
while a tab left open on a rendered page produces none. `issueSession` caps
every deadline at the ceiling, so activity can postpone a sign-in but never
abolish one.

### A ballot lasts ten minutes, the session does not change

A ballot panel is narrower than the session. A panel opened and left on a
shared machine must stop being able to vote, without signing anyone out.

| Step | What happens |
|---|---|
| The panel appears | `POST /api/motions/{id}/ballots/pass` issues a pass: an httpOnly, `SameSite=Strict` cookie, signed, for this user and this motion, on the path `/api/motions/{id}/ballots` only. The answer is a duration (`expiresIn: 600`), counted on the browser's clock |
| A vote or a withdrawal | `guarded` in `src/lib/api/ballots.ts` checks origin, session, then the pass. No live pass: `428 passExpired`, nothing goes to Core |
| One minute left | A dialog counts down. "Continue voting" asks for a new pass. Nothing renews it on its own: a tab left alone must run out |
| Time is up, or the server answered 428 | The page goes to the Dashboard. The session stays: the Dashboard's requests refresh it as usual |

The pass only refuses. Core still checks the token, the frozen roster and the
deadline. In production Core is not reachable from outside (nginx serves only
the frontend, and the superuser port only `/auth` and building requests), so
the pass cannot be bypassed by calling Core directly.

---

## 7. The demo store

`src/lib/mock/` holds `seed.ts` (fixtures) and `store.ts` (selectors that enforce
the same permission matrix and per-building scoping as the real thing).

It is a showroom: it lets you try a screen before its backend exists. It does not
decide anything. Motion drafts already follow the target shape: the store answers
Core's exact DTO through the same schema and mapper. Other domains still have a
richer store shape, which is the debt.

**It is also a liability.** Behaviour lives in two places and can disagree, so
`tests/store` asserts what both sides must share. Retire a domain's old selectors
when that domain moves to Core.

---

## 8. Running it

```sh
npm run dev                       # backend mode; unreachable calls fail loudly
USE_MOCK_DATA=true npm run dev    # demo store, no backend needed
npm run check                     # lint, typecheck, tests. Run before every commit
```

| Variable | Meaning |
|---|---|
| `AGORA_API_URL` | Where Core lives. Unset → every data call fails with a `500` saying so |
| `USE_MOCK_DATA` | `"true"` and nothing else enables the demo store |
| `AGORA_SESSION_IDLE_MINUTES` | How long a session survives **without activity**. Default 60, accepted range 5–1440. A value outside it fails loudly rather than defaulting |
| `JWT_SECRET` | Signs the session cookie. **Required in production** — the app refuses to start without it rather than fall back to the published dev secret |


### Running on the host and in the stack at the same time

You can. `docker-compose.dev.yml` gives the container its own volume for
`/app/.next`, so the two builds no longer share state.

That volume is load-bearing, and the failure it prevents is worth knowing
because it does not look like a build problem. `./core/frontend` is bind-mounted
into the container, so without the volume Next's dev state lives on the host and
is shared with any `npm run dev` or `npm run build` run there. Two dev servers
writing one state directory leave **routes that plainly exist in the source
answering 404** — `/` keeps working, `/login` and `/register` stop, and nothing
in either log says why. The app cannot report the problem, because as far as it
knows the route is simply not there.

If you ever see that symptom, the recovery is:

```sh
rm -rf core/frontend/.next
docker restart agora-core-frontend-1
```

The same shielding is already applied to `/app/node_modules`, and for the same
reason: anything the container generates inside the bind mount has to be given
somewhere of its own to put it.

---

## 9. Where to start reading

Adding a screen? In this order:

1. `src/lib/api/types.ts` — what shape you are rendering
2. `src/lib/auth/permissions.ts` — who is allowed to see it
3. `src/app/api/<domain>/route.ts` — the closest existing handler
4. `src/app/(app)/units/units-screen.tsx` — a page with all four states and
   cross-building rendering handled (wrapped by server `page.tsx`)

Two files repay reading even when you are not changing them:
`src/lib/api/upstream.ts` (how failures are classified) and
`src/lib/api/handler.ts` (the scoping guarantee).

---

## 10. Related documents

- `docs/BACKEND-CONTRACT.md` — what this app needs from Core, and what is missing
- `docs/INTEGRATION-STATUS.md` — what is wired today, and the known limits
