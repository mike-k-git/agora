# Close-bounded legacy VMS user-capability signer

Accepted direction: [Mikhail's proposal](https://github.com/mike-k-git/agora/issues/158#issuecomment-6035054350)
and [Core acceptance](https://github.com/mike-k-git/agora/issues/158#issuecomment-6040303538),
under #132. This is a Core-only signer with **no runtime caller, new API or activation**.
Legacy threshold/ballot semantics and existing VMS claims/preimages remain unchanged.

`createVmsUserTokenSigner()` requires the P-256 private **user** key. It issues fresh
ES256 capabilities with exactly `typ: voting-user+jwt`, `iss: core`,
`aud: cast-withdraw`, `sub: user UUID`, integer `iat` and `exp`. These are not Core
HS256 access tokens, service OPEN/SEAL credentials or erasure credentials.

## Deadline policy

For each authorized operation, load the motion's immutable close time and apply:

```text
iat = floor(nowMilliseconds / 1000)
exp = min(iat + configuredLifetimeSeconds, floor(closesAtMilliseconds / 1000) - 30)
effectiveDeadline = min(closesAtMilliseconds, (exp + 30) * 1000)
```

Lifetime is a positive integer at most 300 seconds, matching the accepted VMS
profile. The signer refuses at/after the effective deadline before signing and
rechecks before returning the result. It captures the supplied deadline once so
mutable inputs or an asynchronous pause cannot extend it. A past/invalid identity,
clock or deadline never yields a capability. Invalid inputs and reached deadlines
are local errors, not transport retries and not automatic motion-state changes.

During the final 30 seconds, `exp` can precede `iat`. That is intentional: existing
VMS verifies expiry with 30-second leeway and caps `exp-iat` only from above.
Do not accidentally require positive nominal remaining lifetime and eliminate
the final voting window. Integer rounding can close acceptance less than one
second early; a capability already outside its rounded grace window is refused.

VMS already rechecks expiry after acquiring the motion lock for cast/withdraw.
With Core's bound, a request checked **after** close is refused even if the seal
job failed or VMS still reports OPEN. The authorization recheck is the boundary;
this does not promise physical database commit before that wall-clock instant.
The existing post-lock comparison uses `<`, while initial JWT verification rejects
at effective expiry. Do not unilaterally claim/change exact-equality behavior.
Use the provider clock as the existing check authority and test boundary/skew
assumptions; no implementation here synchronizes clocks or alters VMS leeway.

## Required caller properties for the later ballot bridge

- Authorize the active actor and selected frozen unit; admin standing is not a
  ballot capability. Load immutable motion data, not browser-supplied close time.
- Call the signer anew for that operation. Keep the token inside Core and never
  reuse a token bounded for one motion on another. Current accepted claims carry
  no motion/unit binding; this trusts the Core-only caller/issuer arrangement.
- Do not mint or perform a fresh-token retry after the effective deadline,
  including after provider `401`. A timeout is still an ambiguous remote result.
- Reconcile the final unit ballot after seal through its authorized receipt (or
  `404` when no live ballot counted). That does not recover every lost request,
  distinguish all old withdrawals, or solve pre-seal `myVote` projection ordering.
- Do not return credentials to frontend/BFF/client components or log them.
  Dedicated runtime key forwarding and the ballot API integration are separate
  reviewed configuration/runtime slices; no shared environment files are edited.

## What stays deferred

#158's exact-fraction thresholds, genuine abstention, separate action cutoffs and
complete-policy commitment are later changes. This signer bounds overall close
through current JWT verification; it adds no VMS-stored close time or independent
cryptographic commitment of that close in the current policy leaf.

For #159 documentation, the accurate distinction is: current VMS remains
OPEN-lifecycle gated **and** its existing expiry recheck can enforce overall close
when the new Core signer applies this accepted bound. The current draft/read code
does not itself mint capabilities or activate that behavior. Separate committed
cutoffs still need the later profile contract.

## Optional provider compatibility probe

The unit suite verifies claims/signatures and signer boundaries. For independent
compatibility evidence, pipe `tests/integration/vms-user-token-vectors.ts` into
`tests/integration/vms_user_token_probe.py` inside disposable VMS tooling:

```sh
pnpm exec tsx tests/integration/vms-user-token-vectors.ts \
  | python /path/to/core/backend/tests/integration/vms_user_token_probe.py
```

Both processes require `VMS_USER_TOKEN_TEST_ONLY=true`. The generator requires a
synthetic `VMS_INTEGRATION_USER_PRIVATE_KEY_BASE64`; the receiver requires the
normal VMS configuration with its matching public key. This may be a two-container
pipeline; the Python receiver must import the actual reviewed `app` package.
When the probe script is mounted outside the source directory in the current VMS
image, set `PYTHONPATH=/app` so it imports the copied provider source, including
its routers, rather than an incomplete installed-package path.
Never point the test at real credentials. Pipe the token stream privately; only
the receiver's pass/fail summary belongs in output. The probe opens no network or
database connection and edits no provider file.

It calls the real provider verifier for maximum/close-bound, final-window and
fractional-close vectors, then checks exact effective-expiry rejection. It also
calls the real cast/withdraw functions with a simulated delayed lock boundary and
asserts their existing post-lock guards reject after close while status stays OPEN.
That is not a live SQL-lock integration test; the VMS suite's
`test_expired_token_on_withdraw_returns_401` and `test_expired_token_returns_401`
in `tests/test_ballot.py` prove the expiry recheck after a real lock wait, but
patch the post-lock leeway to zero. They do not establish acceptance or rejection
within the production 30-second window.

[VMS issue #161](https://github.com/mike-k-git/agora/issues/161) tracks provider-CI
coverage of final-window tokens with `exp < iat`, valid tokens within expiry
leeway, and expiry rejection after lock acquisition using the unchanged
30-second leeway. Its tests must detect changes to either 29 or 31 seconds.
#161 must merge before Core registers this signer in runtime.

The optional probe supplies cross-library compatibility evidence for Core's
`jose` signatures, but imports VMS internals and patches its clock. A provider
refactor can break that probe without a CI signal; #161 supplies the VMS-owned
time-logic coverage in provider CI.

Initial verification used Core-generated vectors against the actual VMS source
at main `63c6313`, built with its existing production Dockerfile: **10 verifier
cases and 10 simulated post-lock guards passed**, including negative `exp-iat`
in the final window and an OPEN motion refusing cast/withdraw after close.
No provider files, databases or running governance instance were changed.
