# Inactive tally/count parsing preparation — #231

24 October 2026. Based on main `ab61e8f` (merged #254 read fixtures), not the
unreviewed publication/ballot stack. Core-only local preparation under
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

## Fixture distinction — provider amendment still pending

At this base the real merged tally directory has 10 cases. Its three 200 bodies
have **no `leaf_count`**. Tests explicitly assert that those unamended bodies are
refused by this future-only parser rather than guessing a value.

The proposal examples start from those literal provider bodies, materialize only
documented nondeterministic matchers, and add a clearly named **consumer-only**
count (1/1/0). Dummy proof strings exercise encodings, not cryptography. The
root-mismatch 500 example is also consumer-only until #231 supplies its real case.
No shared case file, schema, API document or VMS source is edited or copied into
a competing fixture set.

An explicit assertion fails if `leaf_count` appears in the shared success cases:
review the actual provider amendment and replace augmentation with direct fixture
consumption, including the new eleventh error case. Do not simply remove the
assertion or silently accept changed shared artifacts. Current tests consume the
seven existing error fixtures directly and retain their agreed classifications.

## Verification and handoff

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
parser slice. No DB/schema change needs a migration. #231 provider content/tests
are not yet available; this is not acceptance of the amended success/error cases.

Before runtime: exact-head review of the actual #231 API/fixture/provider amendment,
direct consumer acceptance, bounded authenticated read transport, scoped Core
authorization, matched policy/receipt/decision integrity, #214 lifecycle and unknown-
outcome reconciliation, #192 result publication and #193 verifier/download envelope,
BFF/no-store/privacy and cross-service acceptance remain separate gates. A state
200 or SEAL receipt alone cannot finalize results. No new electorate/retention
policy, OAuth dependency, real-user launch or route/worker/signer activation.
Hosted smoke remains disabled. This task does not authorize push, merge or deploy.
