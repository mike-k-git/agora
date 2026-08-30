<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Working in this app

Read `docs/README.md` for the map. The four things that catch people out:

## 1. Two implementations, not one and a fixture

`src/lib/mock/store.ts` answers the same routes as the Core backend, enforces
the same capability matrix and refuses in the same places. `USE_MOCK_DATA=true`
selects it — that switch is the *only* one, and it selects the data source and
the password check together, because a half-migrated login means two sources of
truth about who the viewer is.

**A change to one side needs the same change on the other.** A divergence shows
up as "works in the demo", which is the most expensive kind of bug here.
`tests/store` is what holds them together.

## 2. The session is scope, not navigation

Panel, building and unit live in a signed cookie, never in the URL. Everything
per-building is resolved from the session server-side; the browser names no
organization (`docs/BACKEND-CONTRACT.md` §3.2). Creating something is the one
exception, and even then the id is checked with `membershipFor` before use.

Rights are held **per building**. `viewer.role` is the panel's coarse role;
resolving a capability against it instead of against a membership is how an
administrator of one building gets waved through another.

## 3. Core is smaller than the app

Authentication, organizations, units, memberships and invitations exist.
Motions, proposals, bylaws, notifications, search, chat and the dashboard do
**not** — the tables are modelled and no endpoint is written. Those routes
answer `501`, rendered as a gap rather than a fault.

Before adding a call, check `docs/INTEGRATION-STATUS.md`. Do not invent an
endpoint, and do not fill a missing field with a plausible number: the resident
screen prints "—" for voting weight precisely because nothing stores one.

## 4. Say what the backend cannot

Where Core has no answer, the screen says so rather than guessing — "Not
reported", "Not built yet", an email where a name would go. A value invented to
fill a gap becomes a fact somebody acts on.

## Before you finish

```sh
npm run check     # lint, typecheck, and the tests with an 80% coverage gate
```

`npm run test:live` needs the stack (`make dev-detach`) and `AGORA_LIVE=1`. See
`tests/README.md` for why the two rounds are separate and why they run on plain
Node rather than through a transform.
