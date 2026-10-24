# Core startup/shutdown log sanitization — #171

Follow-up to [Eduardo's #239 review](https://github.com/mike-k-git/agora/pull/239#pullrequestreview-5613691448).
Based on the unchanged approved worker-log head `7ccb7e1`; this branch does not
replace that approval or silently alter the reviewed #253 stack.

All six error log sites in `src/index.ts` now use the existing
`getSafeErrorMetadata`: refresh cleanup stop, erasure delivery stop, HTTP close,
database disconnect, server/worker startup, and the outer initialization catch.
The outer catch still writes to stderr without requiring an initialized logger.
Only approved error types/codes survive. No message, stack, nested cause,
provider payload, connection string, arbitrary name/code or getter is logged.
The diagnostic vocabulary, messages, severity, exit code and shutdown ordering
are unchanged. No new service, worker, route or signer registration.

`tests/api/lifecycle-log-safety.test.ts` executes the real entrypoint after
TypeScript transpilation in a VM, replacing only composition dependencies and
process signals. It does not copy the lifecycle implementation. Pino records go
through a real Fastify logger into a captured stream; pre-logger console arguments
are formatted with Node's real `util.format`. No socket, DB, worker timer, key or
real signal is used. The explicit dependency harness fails on unexpected imports.

Synthetic sentinels cover eight failure stages (initialization, HTTP listen, both
worker starts and all four shutdown operations), nested fields, unsafe names and
codes, throwing/secret getters, non-Errors and preserved approved diagnostics.
Tests assert complete record/output absence, not merely one metadata field.
They also cover startup plus disconnect failure, independent cleanup after all
four shutdown failures, healthy behavior and duplicate-signal idempotence.

Local tools-image verification (Node 24.18.0 / pnpm 10.14.0): **42/42** focused
lifecycle cases and **266/266** full API/unit cases pass, no skips. Source/test
types, build and Prisma validation pass. Six independent disposable-container
controls restore raw error logging at each of the six sites in turn; each fails
at the intended sentinel assertion. No DB/schema, live-service, ELK, browser or
hosted-CI checks ran for this logging-only slice. Test containers and the dedicated
image are removed; source worktree retained.

This is source-side Core
protection, not ELK/pipeline redaction acceptance. The #171 infra work, source
responsibility and real-personal-data ingestion/retention gates remain unchanged.
No push, merge, deployment or voting activation is authorized.
