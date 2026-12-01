# Tests

Two rounds, because the app has two implementations and they must agree.

| | Runs against | Needs |
|---|---|---|
| `npm test` | pure logic and the demo store, in-process | nothing |
| `AGORA_LIVE=1 npm run test:live` | a running Core API (skipped without `AGORA_LIVE=1`) | `make dev-detach`, an administrator account and URL overrides if not using the defaults |

`tests/live/core.test.ts` defaults to `http://localhost:81/api/core` and
`admin@agora.test` / `demo1234`, which predate the HTTPS redirect on `:81`
(`infra/nginx/nginx.conf` redirects to `https://localhost:8443`) and `make seed`
(`admin.sonnenhof@agora.test` / `12345678`). Override with `AGORA_LIVE_URL`,
`AGORA_LIVE_ADMIN` and `AGORA_LIVE_PASSWORD` (and a trusted CA or direct Core
URL for the self-signed dev certificate).

`npm test` fails below **80%** of lines, branches and functions across
`src/lib/**`. `tests/unit/coverage-imports.test.ts` imports every library file
before coverage is collected, so a new file is visible as 0% until tested.
Components and route handlers are outside that scope: they need a
React or a Next runtime.

The server-only modules that import `next/headers` or `next/server` use small
test-runtime stubs in `tests/support/next-*.mjs`. The stubs only make imports
possible; application behavior still has to be covered by tests.

Post-login navigation is covered separately by
`tests/unit/redirect.test.ts`. It accepts same-origin paths, including invite
links, and falls back to `/dashboard` for external origins, protocol-relative
URLs, backslash-normalized URLs, credentials in URLs, and non-HTTP schemes.

## Why the store is tested like a backend

`src/lib/mock/store.ts` is a second full implementation, not a fixture: it
answers the same routes, enforces the same capability matrix and refuses in the
same places. A change that makes the two disagree is a bug whose symptom is
"works in the demo", so `tests/store` asserts the behaviour both sides must
share — and `tests/live` asserts the same statements against Core.

## Why plain Node, and two flags

Node strips the types itself, so there is no build step and no transform
between the source and the coverage report. That was the deciding reason: under
`tsx` the same suites ran green and V8 attributed coverage to nothing at all —
a report of nothing looks exactly like a report of everything, which is the
worst way for a threshold to pass.

- `--conditions=react-server` selects the server entry of `server-only`, whose
  default export throws by design. It is the environment these modules run in.
- `--import ./tests/support/alias.mjs` resolves the `@/` alias, because Node
  reads no `tsconfig.json`.

Type stripping cannot erase a parameter property, which is why `ApiError` and
`ApiClientError` assign their `status` in the body.
