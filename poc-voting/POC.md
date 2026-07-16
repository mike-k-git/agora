# Wireframe POC. What it is and isn't

A vertical slice of the voting engine, built to prove one claim end to end: **a vote whose
result anyone can verify independently, without trusting our server.** Everything else
(CRUD, auth, UI) was deliberately cut to get this claim running and tested first.

## What it does

**Freezes and anchors the roster.** At poll open, the eligible-voter list (who votes, at what
weight) is hashed into a Merkle root, signed, and written to a blockchain contract. Any
after-the-fact roster tampering is detectable against that root.

**Records ballots append-only.** Casts, changes, and withdrawals are events, never updates.
The live ballot is the latest event per unit. Each cast gets a salted commitment, so the
published tree never exposes who voted what.

**Seals with cryptographic evidence.** Closing a poll builds a Merkle tree over the live
ballots, computes the tally/quorum/outcome with an exact-Decimal engine, signs the root, and
anchors it on chain. The decision row and the chain commit must byte-match, verified by
read-back.

**Publishes recountable results.** The tally endpoint returns not just totals but the leaf
ingredients (choice, weight, commitment), so the public can recount and re-fold the tree
themselves. All publish endpoints re-derive from raw rows per request and refuse to serve
(500) if the rebuild doesn't match the anchored root.

**Hands every voter a verifiable receipt.** Salt, inclusion path, and the signed root.
That is enough to prove "my ballot is in the sealed tree" using `verifier.py`, a dependency-free
standalone script that shares zero code with the server (a shared bug can't hide) and exits
non-zero on any mismatch.

**Proves it headlessly.** An end-to-end pytest drives the real HTTP endpoints against a real
local chain: open, cast (with a change and a withdrawal), seal, then checks the decision
against a hand-computed tally and runs the verifier as a subprocess on every receipt, plus a
tampered one that must fail. This test caught a real producer/verifier field-name drift the
unit tests couldn't see.

## What it deliberately fakes

The roster is a **hardcoded fixture** (7 units, one ineligible). Real eligibility resolution
from ownership/occupancy is a part of a CORE. Motion creation is a **stub** (hardcoded
defaults: 50% headcount quorum and 50% majority to win). All lifecycle transitions are **fired
manually** over HTTP without scheduler. The chain is a **local Anvil node** with well-known dev
keys, one org, no UI.

## Known gaps (recorded, not hidden)

**No auth and the receipt endpoint leaks.** Anyone can fetch any unit's receipt, which
contains the salt that de-anonymizes that unit's ballot. The salt must stay in the receipt
(the voter needs it to verify); the fix is access-gating to the owning voter, blocked on auth.
Also untested yet: the zero-leaf (all-withdraw) and all-abstain seal edge
cases (engine-verified, but not exercised end to end).

## Production path

| Need | What it replaces |
|------|------------------|
| Auth (email+password, 2FA) + receipt gating | Open endpoints, receipt privacy leak |
| SAQ worker: scheduled open/seal, anchor retries, stuck-state sweeps | Manual transitions, single-shot anchoring |
| Public testnet (Avalanche Fuji), managed keys | Local Anvil, dev keys |
| Eligibility resolution + real CRUD (orgs, units, ownership) | Fixture roster |
| Real motion-creation API (threshold validation, notice) | Hardcoded stub |
| Frontend (voting UI, live status) + hosted verifier page | curl + CLI verifier |
| Automated tally watcher (re-verify on every anchored root) | Manual re-verification |
