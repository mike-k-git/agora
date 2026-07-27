# vms — voting engine
The stateless-of-domain voting microservice. It receives a motion +
roster from Core, anchors the roster on-chain, accepts ballots, seals, computes
the outcome per unit, and publishes independently verifiable receipts.

## What it is and deliberately isn't
 - Core hands it a motion + roster; it does the crypto/tally, not the policy.
 - Auth is ES256 verify-only: it holds Core's *public* keys and cannot mint tokens.
 - It owns no identity and no eligibility; it trusts the roster it's given.


## How it fits the stack
Behind nginx at /api/vms. Core drives it with two tokens (service → open/seal/{reads},
 user → cast/withdraw). Its own Postgres (vms-db) + an anvil chain for anchoring.
 → running the whole stack: root README / `make dev`.

## Key design
- **Two-token ES256 auth** — service token opens/seals/{reads}, user token casts/withdraws; verify-only.
- **Merkle anchoring** — roster committed at open, ballots at seal; leaves are pseudonymous
  (`commitment = hash(unit_id, salt)`); independently checkable via `verifier.sh`.
- **Co-ownership** — voting is per *unit*; multiple users → one unit → one collapsed weight.
- **Determinism** — total order `(cast_at, seq)` yields a reproducible winner on ties.

## API
- POST /open
- POST /{id}/ballots
- DELETE /{id}/ballots
- POST /{id}/seal
- GET /{id}/{receipt,tally,roster}
- GET /health

Full list is available at `/docs`.

## Running & tests
Run stack → root README (`make dev`)
Host test suite → SETUP.md.