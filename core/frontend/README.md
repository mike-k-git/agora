# Agora frontend

The web application residents and building administrators use: motions and
ballots, bylaws, proposals, the resident directory, notifications.

It is a Next.js app that also acts as its own backend-for-frontend — the
browser never talks to the Core API directly. Everything under `src/app/api/`
runs on the server, holds the session, and decides what a request is allowed to
read before forwarding it upstream.

## Running it

```sh
npm run dev                      # against a real Core backend
USE_MOCK_DATA=true npm run dev   # against the in-process demo store
npm run check                    # lint + typecheck; there is no test runner
```

The demo store is a second full implementation of the same rules, not a set of
fixtures: it is the only way to see motions, bylaws and proposals, which Core
does not serve yet. Sign in with any account listed on the sign-in page.

`npm run check` is the entire automatic safety net. Run it before every commit.

## Documentation

[docs/README.md](./docs/README.md) says which of the five documents answers
which question. If you are here to run the app and it looks broken, start with
[docs/RUNNING.md](./docs/RUNNING.md) — most of what looks like breakage is the
current state of the integration.
