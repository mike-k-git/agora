# Running it, and what you should see

Two ways to run this app. They show you different things, and picking the wrong
one is the most common reason someone thinks it is broken.

**Read §3 before reporting a bug.** What the app does today is mostly correct
behaviour that looks like breakage.

---

## 1. The demo store — to see the product

No backend, no database, no account.

```sh
cd core/frontend
USE_MOCK_DATA=true npm run dev
```

Open `http://localhost:3000` and sign in with any of the accounts listed on the
sign-in page — `admin@agora.test` / `demo1234` is the administrator.

You get the whole product: dashboard, motions, bylaws, proposals, the resident
directory, notifications, both panels, the building switcher. Data lives in
memory and resets when the server restarts.

**This is the right mode for design work, screenshots, demos, and any frontend
change that is not about the backend.**

---

## 2. The full stack — to see the integration

```sh
make dev-detach
```

Then `http://localhost:81`. Nginx serves the frontend at `/`, Core at
`/api/core/`, VMS at `/api/vms/`.

Check it came up:

```sh
curl -sI http://localhost:81/         | head -1   # 200
curl -sI http://localhost:81/login    | head -1   # 200
curl -s   http://localhost:81/api/core/health
```

Create an account and sign in:

```sh
curl -X POST http://localhost:81/api/core/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-8-chars"}'
```

Then sign in with it at `http://localhost:81/login`.

**You will land on a page saying you are not part of a building yet.** That is
correct. See below.

---

## 3. Why you see what you see

### "I signed in and the app is empty"

Working as intended, and it is the single most important thing to understand
about the current state.

Agora is organised by building. Every screen — motions, bylaws, residents, the
dashboard — is scoped to one, and rights are held **per building**: you may
administer one and merely live in another.

The frontend learns that from `memberships` in the session. It gets them from
`GET /auth/me`, and **Core answers `{id, email}` and nothing else.** So a real
login produces a session that knows who you are and nothing about where you
belong. There is no building to show a dashboard for.

Rather than render an app-shaped page with nothing in it, the app sends you to
`/welcome`: who you are signed in as, that an administrator has to add you to a
building, and a way to sign out.

**This is not a workaround. It is the backend's actual knowledge, made
visible.**

> An earlier version filled the gap from the demo store, matching by email.
> Since Core registration is public and unverified, registering a seeded demo
> address was enough to be handed that account's administrator rights. Guessing
> an email is not authorisation, so it was removed. Memberships come from Core
> or they do not come at all.

### "So seeding a building into the database will fix it?"

No. The session is built from what `/auth/me` returns, not from the database
directly. A building can exist, you can be its administrator in
`organization_admins`, and the frontend still will not know — nothing tells it.

### What changes, and when

Issue **#91** extends `GET /auth/me` with `memberships[]`. The day it merges:

- sessions start carrying buildings
- `/welcome` stops catching them and they walk into the app
- the building switcher fills up
- the resident directory reads real units and residents

**No frontend change is needed for that.** The code already handles both cases;
one of them is currently always taken.

After that, in rough order: motions (the centre of the product, entirely
unbuilt), then bylaws, proposals, notifications and search — see
`INTEGRATION-STATUS.md` §2 for the endpoint-by-endpoint state.

---

## 4. What works against a real backend today

| | |
|---|---|
| Registration | ✅ creates an account |
| Login | ✅ password verified by Core |
| Session refresh | ✅ rotates every 15 minutes, invisibly |
| Staying signed in while working | ✅ idle window slides on activity, capped by Core's refresh family |
| Sign-out | ✅ revokes the refresh family upstream |
| Everything else | needs `memberships` — see #91 |

The resident directory is built and was verified against a stub Core: it fans
out over the buildings you administer, joins units with their occupants, and
refuses buildings where you are an ordinary resident. It cannot be reached until
#91 ships, because no session has a building.

---

## 5. Known traps

**Do not run `npm run dev` on the host and the stack at the same time** unless
`docker-compose.dev.yml` still gives the container its own `/app/.next` volume.
Without it both dev servers write one build-state directory, and routes that
plainly exist in the source start answering **404** while `/` keeps working —
with nothing in either log explaining why.

```sh
rm -rf core/frontend/.next
docker restart agora-core-frontend-1
```

**`Export X doesn't exist in target module` after editing a module.** Next's
dev cache lives in the `.next` volume and survives a container restart, so an
export added while the container was cycling can stay invisible. Same recovery:

```sh
docker exec agora-core-frontend-1 sh -c 'rm -rf /app/.next/*'
docker restart agora-core-frontend-1
```

**A session cookie outlives a deploy.** It lives up to an idle hour, so a
change to what the session carries can leave an old cookie verifying but
useless. The app now detects that and asks you to sign in again; if you are ever
stuck signed-in-but-broken, clear the `session` cookie.

**`/login` and `/register` redirect you away when you already have a session.**
That is deliberate. If both look "missing", you are signed in — the header menu
has sign-out, and `/welcome` has one too.

---

## 6. Before you commit

```sh
cd core/frontend
npm run check      # lint + typecheck
```

For anything touching the stack, verify through `:81` rather than a host dev
server — that is the path that was broken in #49 and the one CI exercises.
