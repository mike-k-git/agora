# Core startup/shutdown log sanitization — #171

## Current-main reconciliation — 5 November 2026

Main now constructs the motion catalog and publication services (#315) and the
account-erasure notice service (#279). The harness models both constructors,
checks that motion services receive Core's pool and lifecycle timeouts, and
checks that notices receive the configured mail service and application logger.
Initialization failure cases cover both constructors. The production changes
remain the six safe diagnostic substitutions.

On main e983e25, the previous harness failed all 47 cases. The reconciled
harness passes 57 lifecycle cases and 703 API tests. Type checking and build pass.

The 2 November checks below describe the earlier mail-only reconciliation.


## Current-main reconciliation — 2 November 2026

#239 is landed on main `c84b7a7`. This revision merges main `c772feb` into #259 and reconciles its old explicit
entrypoint harness. The preceding published head was `463fc64`. [Eduardo's review](https://github.com/mike-k-git/agora/pull/259#pullrequestreview-5740343079)
is COMMENTED and asks to approve the actual reconciled head after publication.
It is not a formal approval transferred from the parent.

The main-relative production change remains one existing helper import and the
metadata argument at all six error outputs. No message, severity, exit status,
shutdown order, duplicate-signal handling or mail/service registration changes.
Main's existing "Mail service configured" info record is retained.

The original test harness reproduces 42/42 failures against current main because
`./modules/mail/setup` is missing. The corrected harness explicitly models that
constructor, checks its borrowed app logger and synthetic host/port, and adds
five mail-setup failure scenarios. A throw before mail construction completes
uses the existing outer initialization catch. Healthy output now checks the
mail-configuration and shutdown records, matching main rather than dropping a
legitimate log to satisfy the old assertion. Unknown imports still fail loudly.

Validation on Node 24.18.0 / pnpm 10.14.0: **47 focused lifecycle cases and 661
full API cases pass**, zero failures/skips/cancellations; typecheck and build
pass. Thirteen disposable controls are caught: raw errors at all six sites, both
shutdown-order reversals, removed duplicate-signal guard, removed startup/outer/
refresh-stop exit status and missing failed-start disconnect. Source is restored
after every control. The harness uses VM signals and real Fastify/Pino/console
formatting; no DB/socket/SMTP, real process signal, worker timer, ELK, browser,
hosted CI or deployment acceptance is claimed by these tests.

Known pending compositions also add entrypoint imports: #279's erasure-notice
constructor and the locally tested metadata/publication service factory. Source
merge probes are conflict-free, but each still fails these 47 log cases until
its constructor is named in the strict harness. Separate companion deltas were
proved with 47/47 VM checks; they belong with those composition changes, not an
unrestricted dependency fallback in this current-main correction.

The wider #171 source-plus-narrow-pipeline policy has recorded 22 October owner
decisions; pipeline implementation/real-data ingestion gates remain separate.
Anvil quiet and event.original removal are already on main. This source-side
fix does not establish pipeline redaction or authorize real personal data.

<details>
<summary>Historical branch baseline and original 42/266 verification</summary>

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

</details>
