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

**A brand-new account lands on a page saying you are not part of a building
yet.** That is correct — see below.

---

## 3. Why you see what you see

### "I signed in and the app is empty"

Working as intended, and it is what a new account is supposed to see.

Agora is organised by building. Every screen — motions, bylaws, residents, the
dashboard — is scoped to one, and rights are held **per building**: you may
administer one and merely live in another.

The frontend learns that from `GET /auth/me`, which reports the account and
every building it may act in. An account that was created a minute ago belongs
to nowhere, so there is no building to show a dashboard for. Rather than render
an app-shaped page with nothing in it, the app sends you to `/welcome`: who you
are signed in as, that an administrator has to add you to a building, and a way
to sign out.

**This is the backend's actual knowledge, made visible.** It used to be where
*every* Core login ended, because `/auth/me` answered `{id, email}`. That is
fixed; if a session with units still lands here, it is a bug rather than the
current state.

> An earlier version filled the gap from the demo store, matching by email.
> Since Core registration is public and unverified, registering a seeded demo
> address was enough to be handed that account's administrator rights. Guessing
> an email is not authorisation, so it was removed. Memberships come from Core
> or they do not come at all.

### "So seeding a building into the database will fix it?"

Yes, if you seed it where `/auth/me` looks: a row in `organization_admins`, or a
membership in force with a `unit_id`. The session is built from what the
endpoint returns, not from the database directly — but the endpoint now reads
both relations, so a correctly seeded account walks into the app on its next
sign-in.

The supported way is to have an administrator invite you:
`POST /organizations/{id}/invites` with your email, a unit and a role, then
claim the token it returns.

### What to expect once you are in a building

- the panels you can use are decided by what you hold: a unit puts you in the
  resident panel, an `organization_admins` row in the admin one, and most people
  have exactly one of the two
- the building switcher lists the buildings that mean something in the panel you
  are standing in, and switching **re-reads your rights from Core** rather than
  trusting the cookie
- the resident directory reads real units and real occupants
- everything governance-shaped — motions, bylaws, proposals, notifications,
  search, the dashboard — still answers `501`, because Core has no endpoints for
  any of it. That half of the product runs only in the demo store

---

## 4. What works against a real backend today

| | |
|---|---|
| Registration | ✅ creates an account |
| Login | ✅ password verified by Core |
| Session identity | ✅ name, every building, every unit held in it, administrator rights per building |
| Building and panel switching | ✅ rights re-read from Core on every switch |
| Session refresh | ✅ rotates every 15 minutes, invisibly |
| Staying signed in while working | ✅ idle window slides on activity, capped by Core's refresh family |
| Sign-out | ✅ revokes the refresh family upstream |
| Resident directory | 🟡 reachable for the first time. Written and traced against a real Core, never exercised by a real session — treat surprises as expected |
| Unit detail | ❌ `GET /units/{unitId}` does not exist upstream |
| Everything governance-shaped | ❌ no endpoints exist |

### Acceptance checklist for a real Core

Worth walking once after any change to the session:

1. an account with no buildings lands on `/welcome` and can sign out
2. an account with one building and one unit reaches the dashboard, switcher
   showing a single entry
3. an administrator of A who lives in B is offered both panels, and the active
   building follows the panel
4. an administrator with no unit cannot enter the resident panel, and nothing
   crashes when they try
5. two units in one building show as `Owner · 1B +1` and produce two ballots
6. a building with no address renders without an empty line, and one with no
   name does not throw
7. a membership revoked between two clicks produces a clear refusal on the next
   switch, not a `401`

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

That applies to this change in particular: a membership now carries `units[]`
instead of a single role and unit, so every cookie issued before it fails
validation and is answered with a sign-in prompt. One sign-in, once.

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
