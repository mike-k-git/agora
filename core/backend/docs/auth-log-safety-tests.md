# Core request/error logging safety — #171 focused fix

Baseline main `9e375a5`; branch `test/171-core-auth-log-safety` is independent of
#218. This changes Core's request serializer and request-handler error metadata;
no auth-flow, route, credential, infrastructure or shared pipeline policy changes
are made. Only synthetic credentials/personal-data sentinels are used in tests.

## Coverage

`tests/api/auth-log-safety.test.ts` builds the real Fastify app with logging
enabled at info level and captures its complete JSON log stream. Auth services
are injected stubs; all unrelated dependencies fail if unexpectedly called.
Assertions scan all records/fields/free text for raw, URI-encoded and JSON-escaped
sentinels, rather than inspecting just one supposedly redacted field. A logging
off switch cannot satisfy the test: incoming/completed records and request-ID
correlation must exist. Failure messages identify a label, not a captured dump.

Fourteen cases cover:

- Malformed JSON/parser context and rejected invalid request IDs.
- Strict body/schema errors with nested/extra password/token fields.
- Expected login refusal with a sensitive nested cause.
- Invalid bearer/cookie data and verifier failure.
- Unexpected error message/stack/cause/provider-like request/response payloads.
- A safe 503 ApplicationError wrapping that provider-like failure.
- A thrown non-Error payload.
- Successful token/account responses containing credentials/email/name/user ID.
- Query credentials on an unregistered/rejected auth endpoint.
- Sensitive arbitrary error `name`/`code` metadata.
- Registered path parameters, unknown paths, encoded queries and Host headers.
- Sensitive metadata inside a safe ApplicationError wrapper.
- Exact metadata vocabulary, getter avoidance and safe diagnostic preservation.
- Logger option composition that cannot accidentally override the safe request serializer.

No email-verification/reset/mail/TOTP routes are introduced to exercise the
future fields. They appear only in rejected bodies, a rejected URL, or injected
provider-like errors. The successful auth test checks log exclusion, not hiding
fields that are deliberately returned to the authorised client.

## Reproduced findings and fixes

Before the fix: focused run **8 pass, 2 fail**; full API/unit run **208 pass,
2 fail** (210 total). The regressions asserted the required safety property,
not that emitting a secret was acceptable. This branch does not include #218's
eight primitive tests or its candidate SQL tests.

1. **Automatic request URL logging:** baseline Fastify request serialization logged
   the raw URL. A POST to the nonexistent `/auth/password-reset/request` with a
   synthetic query token/email returns a safe 404 but still copies those values
   into the request log. Rejected/nonexistent routes are not a safe exclusion.
   This is a real HTTP-injection/log-capture reproduction, not proof that a reset
   endpoint exists or has been activated.
2. **Unbounded error metadata:** baseline `src/app.ts:getErrorMetadata` copied `Error.name`
   and string/number `code` directly to `errorType`/`errorCode`. Injecting a
   provider-like error with sensitive values in those fields reproduces a log
   leak even though its message/stack/cause/payload are otherwise omitted. This
   establishes unsafe metadata pass-through, **not** a demonstrated remote
   attacker-to-live-SMTP error-metadata path.

The original eight passing cases retain the safe request-body/header/error
behaviour and safe diagnostics (`Error`, `ECONNREFUSED`, fixed error message and
request correlation) so a fix cannot simply disable logging.

`src/middleware/log-safety.ts` now supplies the request serializer used by
`buildApp`, including default logging and configured streams/levels. The request
record contains only an approved HTTP method and the registered route pattern
(or a fixed unmatched marker), not raw URL, parameter values, Host, remote
address, headers or body. The log field is now `req.route`, not `req.url`.
Existing automatic completion status/timing and request correlation remain.
Custom logger options cannot override this request serializer accidentally.

The request error handler uses an exact allowlist for diagnostic type/code
values. Unknown Error names fall back to a native type/`Error`; unknown codes
are omitted. Non-Error throws retain only their JavaScript type. Metadata name
and code accessors are not invoked and codes are not string-coerced. Normal
safe diagnostics such as `TypeError`, `PrismaClientKnownRequestError`, `P2002`
and `ECONNREFUSED` remain. No raw rejected metadata is logged as a fallback.

The fix covers this Core request/error boundary, not arbitrary explicit logging
elsewhere. ApplicationError details remain trusted public messages supplied by
Core call sites; wrapping raw provider text as a public detail is not made safe
by metadata sanitization. Existing caller-supplied request-ID syntax/correlation
semantics are unchanged; these tests do not claim to detect a secret deliberately
placed in an otherwise valid correlation ID.

## Post-fix local evidence

**All 14 focused tests and all 214 API/unit tests pass**, including both original
red regressions and the four added boundary cases. Both TypeScript checks,
production TypeScript build and Prisma schema validation pass. No tests are
skipped or converted to TODO. All 200 pre-existing API/unit tests remain green.

Reproduce in the Core tools image, after `pnpm prisma:generate`:

```sh
pnpm exec tsx --test tests/api/auth-log-safety.test.ts
pnpm test
pnpm typecheck
pnpm build
pnpm prisma:validate
```

No live database is needed. PostgreSQL, SMTP/catcher, browser/BFF, proxy/WAF,
Filebeat/Logstash/Elasticsearch and deployed production transport were not tested.
These source-side tests do not lift the real-personal-data ingestion gate.

## Remaining acceptance

Review the diagnostic allowlists and new request-log shape with Core/Infra
reviewers before rollout. Collector rules or dashboards relying on raw request
URLs must not restore them to recover observability. Shared ingestion, WAF,
frontend and real-data policy decisions under #171 remain separate gates.
Publication does not establish deployment acceptance or approve real-data ingestion.
## Worker tick follow-up — #171 / #222, 21 October

The OPEN and account-erasure timer catch paths now call the existing
`getSafeErrorMetadata`, not raw `error.name`. Messages/stack/cause/payload remain
absent; arbitrary names/codes are discarded, getters are not invoked, and approved
type/code diagnostics survive. No helper vocabulary or logging/pipeline policy
change, delivery semantics, timeout, worker default or activation is introduced.

`tests/api/worker-log-safety.test.ts` drives actual service `start()` failure
callbacks, captures complete logger records and always stops the service/timeout.
Ten cases cover custom names, name/code getters, known P1001, unknown codes and
non-Error payloads across both workers. The corrected baseline run on main
`1561650` fails eight intended assertions and passes two non-Error cases; the
fixed tree passes all ten. An earlier fixture used an invalid 40s erasure-client
timeout; it was corrected to 10s within the existing budget before the meaningful
baseline run. No runtime timeout was relaxed.

Fresh Node 24.18.0: both TypeScript checks, all 224 API/unit tests (no skips), build
and Prisma validation pass. No DB, browser, pipeline/ELK or live provider test is
claimed for this source-side follow-up; #171's wider logging policy remains open.
