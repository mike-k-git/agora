# vms – voting engine

The stateless-of-domain voting microservice. It receives a motion +
roster from Core, anchors the roster on-chain, accepts ballots, seals, computes
the outcome per unit, and publishes independently verifiable receipts.

## What it is and deliberately isn't

- Core hands it a motion + roster; it does the crypto/tally, not the policy.
- Auth is ES256 verify-only: it holds Core's *public* keys and cannot mint tokens.
- It owns no identity and no eligibility; it trusts the roster it's given.

## How it fits the stack

Sits behind Nginx at `/api/vms`. Core drives VMS with three ES256 tokens:
a **service token** for `open`, `seal`, and the `GET`s, a **user token**
for `cast` and `withdraw`, and an **erasure token** for the GDPR sink.

VMS maintains its own PostgreSQL instance (`vms-db`) and anchors to an EVM chain
using **Anvil** in development and **Avalanche Fuji** in production.

- **Running the full stack**: See root 'README.md' or run `make dev`.

## Anchoring contract on Fuji

Deployed once out of band by the anchoring wallet. `Anchors.writer` is immutable and
set to `msg.sender` at construction, so **only the deploying key can ever execute**
`commit`.

- **Address**: `0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` (Chain 43113)
- **Deploy Tx**: `0x20baa23a55969ae4bbb3b04a56bdf1488b9d0a7006d5493108d0260b2827cfae`
(Verified on Snowtrace, `evmVersion: cancun`)
- **Deploy block**: `57930142`, pin as `ANCHOR_DEPLOY_BLOCK` to set the floor for
anchor log scan.
- **RPC Endpoint**: Must use [https://api.avax-test.network/ext/bc/C/rpc](https://api.avax-test.network/ext/bc/C/rpc).
Third-party endpoints enforce strict block range limits on `eth_getLogs` that
reject full log scans.
- **Do Not Redeploy**: 'CREATE' addresses depend on the deployer's nonce, and
Fuji state is persistent. Redeploying generates a new contract address; pin
the values above instead.

## Key design

- **Three-token ES256 auth** – service token opens/seals/reads, user token casts/withdraws,
  erasure token drives the GDPR sink; verify-only.
- **Merkle anchoring** – roster committed at open (`leaf = hash(motion_id, unit_id, weight)`),
  ballots at seal (`leaf = hash(motion_id, commitment, choice, weight)` with `commitment =
  hash(unit_id, salt)`, so a ballot leaf names no unit); a ballot receipt is independently
  checkable with `verifier.sh`.
- **Co-ownership** – voting is per *unit*; multiple users → one unit → one collapsed weight.
- **Determinism** – the live ballot for a unit is its highest `seq`, so a `cast_at` tie still
  resolves to one reproducible winner.

## API

| method | path |
| --- | --- |
| POST | /motions/open |
| POST | /motions/{motion_id}/ballots |
| DELETE | /motions/{motion_id}/ballots/{unit_id} |
| POST | /motions/{motion_id}/seal |
| GET | /motions/{motion_id}/receipt/{unit_id} |
| GET | /motions/{motion_id}/tally |
| GET | /motions/{motion_id}/roster |
| GET | /motions/{motion_id} |
| PUT | /internal/v1/account-erasures/{event_id} |
| GET | /health |

Full request and response contract, with every status code: [API.md](API.md).

The service also publishes generated OpenAPI at `/openapi.json`, with Swagger UI at `/docs`
and ReDoc at `/redoc`, but only where `OPENAPI_ENABLED` is set. It is off by default and
unset in production.

Two version numbers, deliberately independent. `pyproject.toml` carries the vms package
version. The `version` FastAPI reports in `/openapi.json` is the API contract's, and it moves
when a request or response shape changes.

## Running & tests

Run stack → root README (`make dev`)
Host test suite → SETUP.md.
