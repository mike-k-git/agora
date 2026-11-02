# Inactive Core decision verifier (#276)

This slice implements verification only: no database, aggregate writer, terminal
transition, public result/receipt DTO, route, scheduler, runtime registration or
deployment setting. It is based on #268's strict API 0.5.0 tally parser.

## Accepted boundary and dependencies

- [B01–B06 owner answer](https://github.com/mike-k-git/agora/pull/276#issuecomment-6466142279).
- [Temporary Fuji finality qualification](https://github.com/mike-k-git/agora/pull/276#issuecomment-6466892103).
- `vms/API.md` recipes 1–3 define the unchanged encoding, EIP-191/secp256k1
  signature and roster tree. No VMS implementation import is used.
- Core pins `@noble/curves` and `@noble/hashes` **2.4.0**; curves depends on the
  same hashes version. Both require Node >=20.19.0, within Core's pinned Node 24
  runtime. The root lockfile change is explicitly authorized for these packages
  only. Exact versions remain visible for independent dependency review.
- #280 must publish/reproduce the shared byte/signature/uint64/negative vectors
  **before this verifier merges**. Supplemental consumer tests and the existing
  published API worked example are not a substitute for provider acceptance.

## Inputs and checks

The caller supplies a Core-owned captured context: canonical motion ID, retained
SEAL transaction hash, exact frozen HEADCOUNT policy and one entry per distinct
frozen unit with its exact positive four-decimal weight. No user IDs or live
memberships are taken. The future repository must validate timely OPEN, delivered
SEAL, absent stop intent, expected lifecycle and exact context fence under locks
before calling this module, and recheck that fence before writing anything.
The verifier does not provide those lifecycle/authorization checks itself.

It captures and validates all inputs before RPC, then:

1. Strictly parses the tally, including unsigned count/time/hash. Binds motion,
   policy and `anchored_tx` to the captured context/SEAL receipt.
2. Rebuilds the roster root from distinct unit/policy leaves (0x02/0x03), sorted
   byte leaves, 0x01 nodes and unchanged odd-node promotion. Compares the root.
3. Checks aggregate bounds, exact headcount quorum and outcome with bigint
   arithmetic, including the empty denominator. This is consistency checking,
   **not an independent recount of secret ballots or a proof of leaf_count**.
4. Rebuilds the exact twelve-word/384-byte decision digest with SHA-256: raw
   right-padded UUID, kind 1, version 1, roots, uint64-bounded exact 4-dp numbers,
   enum words and bool. No float parsing, packed ABI or separator-deletion alias.
5. Matches the supplied primitive, then recovers the signer over
   `keccak_256("\x19Ethereum Signed Message:\n32" || rebuiltDigest)` and compares
   it with the configured trusted writer. It never recovers against a supplied
   primitive without the rebuild and never uses Core's ES256/JWT credentials.
   Ethereum v=27/28 and normalized recovery bits 0/1 are accepted; EIP-155/other
   recovery values and malformed signatures are rejected. Signature bytes are
   retained unchanged; replay conflict handling belongs to the future writer.
6. Makes fresh read-only calls to the trusted RPC, requiring its actual chain ID.
   Resolves `finalized` on Fuji 43113 or `latest` on Anvil 31337 once, then reads
   `writer()` and BOTH roster/decision commitment slots at that block number.
   Configured authority is never selected by a tally, receipt or redirect.
   Re-reads that numeric block's number/hash/time after the calls to reject
   inconsistent/reset observations. This is not a claim of an atomic RPC snapshot
   or arbitrary-chain reorg handling; only the two explicitly agreed chains are
   supported. Records chain, contract, writer, block tag/number/hash/time and local
   verification time.

The crypto codec can reproduce the API's `weight` worked example, but the Core
context verifier deliberately supports only the accepted frozen HEADCOUNT path.
Unsupported versions/profiles do not fall back silently.

## Outcomes, finality and hash display

- `verified`: exact signed/context-bound aggregate attestation and required chain
  commitments match. It does **not** attest an independent secret-ballot recount.
- `pending / anchor_not_final_yet`: a Fuji slot is zero under the temporary
  pre-#283 acknowledgement profile. Nonzero contradictory slots still fail.
- `unavailable`: required RPC failed, timed out or could not provide a bounded
  valid JSON-RPC response. No fabricated zero slot, result, retry-SEAL or cancel.
- `operator`: identity/policy/digest/signature/aggregate/chain/writer/commitment
  contradiction or malformed chain evidence; no state writer runs here.

`fujiAcknowledgementsFinalized` defaults false. Enable it only after reviewing
the **deployed** #283 provider and rollout, not merely because its PR exists or
merges. Under that profile zero after acknowledged SEAL is an operator failure.
Anvil zero is always an operator failure/reset, never Fuji-style finality lag.
Already persisted final aggregates are not reverified by this module.

The unsigned `anchored_tx` is bound internally to SEAL but is not independently
receipt/log-proven here. The returned evidence always says `anchorLink: withheld`.
No verified hash/link is exposed; the optional #193/B02 receipt/Committed-log
display proof is a separate future step, not a gate silently added to finalizing
an otherwise verified aggregate. No explorer dependency is introduced.

`leaf_count`, `sealed_at` and `anchored_tx` remain unsigned. Original strings and
timestamp precision are retained. **Any difference in an already stored unsigned
field is a conflict**, just like a signed-field difference, per Mikhail's B04
correction. This verifier has no existing-result read or replay adjudication;
the immutable writer must compare every field and never overwrite it.

## Capability, transport and resource limits

Only successful verification mints a frozen opaque handle. `inspect()` accepts
only this verifier instance's original handle, not a caller boolean, cloned or
structurally forged object. Inspection returns a defensive copy of the privately
retained evidence. Handles are ephemeral, not restart-proof storage or permission
to bypass a future commit fence. A future finalizer must obtain fresh verification
after restart and recheck its captured database context at commit.

The caller explicitly supplies one whole-proof RPC deadline, response-byte cap
and maximum frozen units. Constructor guardrails are 1–120000 ms, 256–1048576
bytes per RPC response, and 1–100000 units; **these are code capacity limits, not
selected/measured deployment allowances**. No C04/tally/RPC deployment budget is
approved here. Calls are sequential, with one deadline across headers and body
reads, fatal UTF-8 and matching JSON-RPC envelope/id validation. Redirects,
ambient credentials and caching are disabled. Late replies are cancelled and
unknown/failed reads are not retried automatically. Errors contain fixed codes,
not URL values, raw exceptions, response bodies or ballot data. No logger is
required and no raw HTTP/RPC object is retained in verified evidence.

## Acceptance and rollout still required

Consumer tests cover the published known digest/signature, independent Node
SHA-256 roster oracle, decimal/uint64 edges, malformed/changed fields, counterfeit
primitive attacks, signer/context/commitment mismatches, block pinning/reset,
temporary/finalized Fuji profiles, capability isolation, input mutation, bounded
malformed/late RPC and actual loopback HTTP. A synthetic RPC is not Anvil/Fuji
provider acceptance, and local signatures are not #280's shared signature vector.

Before merge/activation: consume #280's canonical vectors/provider oracle tests;
independently review exact crypto versions and verification/RPC behavior; compose
with canonical prerequisites; implement and review atomic immutable storage and
its exact context/replay fences; agree B07 public adapters; select measured
budgets and the coordinated #283 deployed profile. Real >=30-minute
vote-to-visible-result/browser/chain acceptance remains separate. No public API
or provider response schema/version changes in this slice.

## 31 October decimal correction

Accept API leading-zero decimals without the former 21-character spelling limit. Numeric words retain exact uint64 conversion; padded zero passing thresholds remain invalid. Compare policy values numerically against frozen policy while retaining original provider strings. Frozen roster weights and policy preimages are never normalized. Canonical #293 vector consumption remains a merge prerequisite; these regressions are local consumer tests, not provider acceptance.

## Canonical vectors — 31 October

#293 is merged. `decision-canonical-vectors.test.ts` reads the canonical shared JSON directly and checks every decision digest (seven), signature recovery and all three rejected decimals. Collection fails if the file or required boundary/leading-zero cases disappear; no fallback or copied fixture is used. Full Core API suite: 380 pass, typecheck/build pass. A changed expected digest fails the consumer test. This closes the canonical primitive-vector consumption prerequisite; independent implementation review, finality profile and runtime acceptance remain separate.
