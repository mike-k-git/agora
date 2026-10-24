# Inactive tally/count parsing preparation — #231

Updated 25 October 2026. Based on main `ab61e8f` (merged #254 read fixtures), not
the unreviewed publication/ballot stack. Core-only local preparation under
[#231 agreement](https://github.com/mike-k-git/agora/issues/231#issuecomment-6382964589)
and [#214 read qualifications](https://github.com/mike-k-git/agora/issues/214#issuecomment-6251047389).

## Implemented boundary

`src/modules/motions/tally-read.ts` is a pure, inactive parser/classifier. It takes
an already-observed HTTP status/body and trusted motion/frozen-unit context. It
does not send HTTP, sign, retry, authorize a caller, query/persist data, log,
register a route, map a public DTO or change Core motion state.

- `leaf_count` is required, numeric, non-negative, integral and safely representable
  without JS precision loss. Missing/null/string/boolean/fractional/negative/unsafe
  values fail closed; an explicit zero remains zero, never a fallback.
- Compare the exact requested motion identity. Count cannot exceed the number of
  DISTINCT units in the immutable Core snapshot. That context must not come from
  candidate users, overlapping tenure notices, current memberships, voter count,
  tally weights or the provider response. No hard-coded 500-unit capacity cap.
- Preserve canonical four-place decimal strings and the original UTC timestamp;
  no Number conversion/summing of weighted tallies to derive participation.
- Validate field types, closed outcomes/bases, ratios, hash/signature encodings,
  version 1 and the expected wire field set. Return a fresh parsed object.
- Accepted `409 motion is not sealed` is rejected for this read. Authentication,
  expected-motion 404 and all 5xx are operator-required, even with malformed or
  non-JSON bodies. Unexpected statuses/bodies fail closed. Return only closed
  local error codes, never provider text, a retry instruction or an invented tally.

The output is intentionally **`kind: "parsed"`**, not a verified result or delivery
success. No signature recovery, digest recomputation, expected-policy/root/SEAL-
receipt matching, chain verification or outcome/quorum recomputation is implemented.
Even well-formed contradictory proof/tally metadata can pass this syntax boundary;
it must not be published or finalize a motion on that basis.

`leaf_count` is not an independently signed scalar. Keep the agreed decision
preimage/version unchanged. Trust in its relation to the sealed leaves still
requires the provider's reviewed root-rebuild behavior and acceptance tests;
range checks and valid-looking hashes/signatures do not supply that proof.

## Direct amended-fixture consumption — #255

Core approved the actual provider amendment at
[`98274b4c6244807a37322130c1b7c1297a7a4319`](https://github.com/mike-k-git/agora/pull/255#pullrequestreview-5640482019).
The retained consumer tests now require and directly read **all 11** real tally
case files. The three success counts remain the provider's literal integers
(1/1/0); the eighth error case is `500-root-mismatch`, class `operator`. No count
or error body is augmented, synthesized, defaulted or coerced. Only documented
nondeterministic proof/time string matchers become dummy values for syntax tests,
not valid cryptographic evidence.

The tests strictly validate case metadata, GET/path/no-body, filename/status and
the shared class, and require the exact reviewed case inventory. Missing or new
cases fail collection rather than being ignored. Missing-count regressions now
delete the field from each actual success body and require rejection. Existing
non-negative/safe-integer, motion/unit bound, decimal, proof and error controls
remain; count-to-weight consistency and signature verification are not supplied.

**Dependency/rollout:** #255 is still open when this update is prepared. This
branch's `ab61e8f` base still has the old 10-case set. An ordinary test run on that
base intentionally fails the explicit fixture-inventory prerequisite. Do not copy
provider files into this branch, skip tests or reintroduce synthetic values to make
it green. Verification composes the unchanged Core implementation and retained
tests with exact reviewed #255 fixtures in a disposable runner; no tracked shared
artifact or VMS file changes. After the provider owner merges #255, rebase this
Core-only branch onto the actual merge and rerun the normal suite before publishing
or using the consumer. This test dependency is not permission to merge #255.

## Original preparation verification — historical `84a7686`

Native macOS verification on Node 24.18.0 / pnpm 10.14.0:

- All **20/20** focused tally/count parser tests pass, no skips.
- Full `pnpm test`: **234/234** API/unit tests pass, no skips.
- `pnpm typecheck`, `pnpm build`, `pnpm prisma:validate`: pass.
- Six independent disposable-copy controls fail at the intended assertions:
  defaulting absent count to zero, numeric coercion, missing motion identity,
  missing frozen-unit bound, accepting another preimage version and softening an
  integrity error. Each source mutation is restored; tracked source is untouched.
- Runner and restored control source match the implementation worktree. All
  dependencies/generated clients/build/control artifacts stay in the disposable
  copy, not the source worktree. The initial control launcher used the wrong pnpm
  package path; fixing that path allowed the six intended assertion failures above.

Docker was unavailable at verification time. No DB tests, schema/database drift,
provider/live-VMS, BFF/browser, hosted-CI or deployment checks ran for this pure
parser slice. No DB/schema change needed a migration. These historical runs used
the clearly separated synthetic proposal examples before provider content existed;
they must not be described as the later direct amended-fixture acceptance.

## Retained amended-fixture verification and handoff

Retained-test verification on Node 24.18.0 / pnpm 10.14.0 in the repository tools
image, composed with byte-exact shared artifacts from #255 `98274b4`:

- **21/21** focused tests and **235/235** full API/unit tests pass, no skips.
- Source/test types, build and Prisma validation pass.
- Six independent disposable-container controls fail at their intended assertions:
  missing-count default, numeric coercion, lost motion binding, lost distinct-unit
  bound, unsupported preimage version and softened root-mismatch handling.
- A separate run overlays the unamended 10-case source-base fixtures and **fails
  as expected** at the explicit #255 prerequisite. This is a dependency guard,
  not a passing ordinary run on the current branch base. No fixtures are skipped.
- Core source/tests match the tested copy; exported shared artifacts match the
  reviewed provider commit byte-for-byte. Dependencies/generated/build/control
  artifacts stay in disposable copies/containers and are removed after verification.

The earlier #255 review-only adaptation also passed 21 focused / 235 full API/unit
tests, types, build and Prisma validation with parser `84a7686`. That review ran
161 focused / 689 full VMS tests against PostgreSQL/Anvil with zero failures/errors/
skips and separate provider controls. Those are review results, not a new provider
run for this Core-only test update. No DB/migration/drift, live-VMS, BFF/browser,
hosted-CI or deployment checks ran for this retained-test-only update. Parser
behavior is unchanged (only its inactive-status comment is updated); no schema,
wire shape, shared fixture, route, worker, signer or authentication changes.

Before runtime: provider merge/base update and retained consumer rerun, independent
Core review, bounded authenticated read transport, scoped Core
authorization, matched policy/receipt/decision integrity, #214 lifecycle and unknown-
outcome reconciliation, #192 result publication and #193 verifier/download envelope,
BFF/no-store/privacy and cross-service acceptance remain separate gates. A state
200 or SEAL receipt alone cannot finalize results. No new electorate/retention
policy, OAuth dependency, real-user launch or route/worker/signer activation.
Hosted smoke remains disabled. This task does not authorize push, merge or deploy.
