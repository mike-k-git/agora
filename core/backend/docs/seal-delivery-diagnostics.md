# Inactive SEAL diagnostic preparation — #192 / #265

27 October 2026. Small Slice A prerequisite, based on #266 `fb27550` / #262
`6ad019d`, both on main `1373e88`. Core-only. The selected
[operator-code table](https://github.com/mike-k-git/agora/pull/265#issuecomment-6420023983)
is implemented as a pure mapping plus fixed recovery-display allowlist additions.
This is not a durable sender, disposition repository, migration or recovery tool.

## Boundary

`toSealDeliveryDiagnostic` accepts a trusted internal **failure** observation,
not raw HTTP/browser input or an anchor receipt, and returns only kind/errorCode.
It never logs, sends, schedules, persists, completes a command or changes status.
The existing client and classifier are unchanged. No runtime caller imports the
mapper; its client import is type-only.

| Input class/cause | Diagnostic |
| --- | --- |
| Exact documented SEAL retries | Same `documented-retry` class and fixed `anchor_insufficient_funds`, `anchoring_incomplete`, `lock_unavailable`, `chain_unavailable` |
| `seal_transport_failure` / `seal_response_transport_failure` | `transport-unknown` retained, code renamed to existing `transport_failure` / `response_transport_failure` |
| Reconcile-required `motion_not_open` | `reconcile-required`, `seal_reconcile` |
| Four recognized integrity 409 causes | `operator-required` with `no_roster_commitment`, `roster_diverged_from_anchor`, `chain_commitment_mismatch`, `proof_commitment_mismatch` |
| Recognized auth/routing HTTP failures and non-503 5xx | `operator-required`, exact `http_NNN` |
| Malformed/unknown response, unknown/cross-class code | `operator-required`, `invalid_seal_response` |
| Recognized `not-sent` | Remains `not-sent` with its existing fixed local code |

All 500s remain `http_500`, including ballot-weight disagreement. No new body read
or inference of the particular 500 cause. Malformed/undocumented 503 never becomes
ordinary retry. The mapper's recognized HTTP statuses are narrower than the
terminal's existing historical 100–599 display rule. Both require a literal
eight-character `http_NNN`, rejecting newline/Unicode-line-ending suffixes.
The explicit length check is defense in depth: the existing non-multiline
JavaScript regex already rejects those suffixes. This is not a newly fixed
newline-acceptance bug or a widening of recovery authority.

Local codes are `invalid_seal_target`, `invalid_seal_clock`,
`invalid_seal_preparation`, `seal_signing_failure`, `seal_deadline_reached` and
`seal_credential_expired`. Allowlisting these existing client constants preserves
useful local diagnostics without inventing an HTTP failure. Unknown identifier-
shaped/private strings and raw transport-prefixed client names remain suppressed
by the recovery display sanitizer; map those transport names at the future durable
boundary before persistence.

## No new authority

The diagnostic kind is not a durable disposition or permission to retry. A future
repository still needs native eligibility/lease/generation fences, motion-first
locking, restart-safe retry spacing and atomic receipt/completion. Preserve the
original attempt/observation history: `not-sent` cannot establish whether dispatch
permission was previously recorded. This mapper does not rewrite either phase.

The recovery parser/CLI/repository kind restrictions are unchanged: SEAL list,
inspect, requeue and generic recovery remain unsupported. Adding display codes
does not add reason codes, remove a reconciliation hold or authorize an OPEN
requeue of a SEAL command. Read-only SEAL inspection is a separate follow-up.
Receipt handling and validated aggregate finalization remain separate Slice A/B
work; no diagnostic becomes a result or receipt.

## Verification scope

Tests consume the actual merged 17 provider cases through the existing one-send
client, materializing only documented hash matchers. Other cases pin transport
renaming with unknown effect, all local codes, exact HTTP/error namespaces,
unknown/private and cross-class suppression, unchanged observations and continued
CLI/service refusal before any connection/repository mutation. Existing OPEN/
erasure API regressions remain in the full suite.

Fresh native Node 24.18.0 / pnpm 10.14.0 verification: **95/95 focused** and
**300/300 API/unit**, zero failures, cancellations or skips. Source/test types,
build and Prisma generation/validation pass. Three disposable controls fail at
their intended assertions: transport uncertainty softened to documented retry;
missing `chain_unavailable` allowlisting; recovery target widened to SEAL. Restored
source/tests are byte-identical to the retained tree and the final 95-case focused
run passes. The first iteration's two redundant type-narrowing assertions were
fixed before these complete checks. Runtime entrypoints, client/classifier and
recovery CLI/repository authority are unchanged.

No DB/schema/migration, live VMS/chain/Fuji, browser, hosted-CI, performance or
deployment acceptance is supplied. No new route/worker/signer/default, network
run or real-user activation. This branch does not complete Slice A or any epic.
