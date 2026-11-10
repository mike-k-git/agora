# vms – voting engine

This is the voting microservice. It is stateless of the domain. It receives a motion and a roster
from Core. It anchors the roster on chain. It accepts ballots, seals them, and computes the outcome
for each unit. It then publishes receipts that a caller can verify without help.

## What it is and deliberately isn't

- Core gives the service a motion and a roster. The service does the cryptography and the tally.
  The service does not do the policy.
- The authentication is ES256 and verify-only. The service holds the *public* keys of Core. The
  service cannot mint a token.
- The service owns no identity and no eligibility rule. It trusts the roster that Core gives it.

## How it fits the stack

The service runs behind Nginx at `/api/vms`. Core drives vms with three ES256 tokens. The **service
token** guards `open`, `seal`, and the `GET` routes. The **user token** guards `cast` and `withdraw`.
The **erasure token** guards the GDPR sink.

vms keeps its own PostgreSQL instance, `vms-db`. It anchors to an EVM chain. It uses **Anvil** in
development and **Avalanche Fuji** in production.

- **To run the full stack**: read the root 'README.md', or run `make dev`.

## Anchoring contract on Fuji

The anchoring wallet deployed this contract once, out of band. `Anchors.writer` is immutable. The
constructor sets it to `msg.sender`. **Only the deploying key can ever execute** `commit`.

- **Address**: `0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` (Chain 43113)
- **Deploy Tx**: `0x20baa23a55969ae4bbb3b04a56bdf1488b9d0a7006d5493108d0260b2827cfae`
  (Verified on Snowtrace, `evmVersion: cancun`)
- **Deploy block**: `57930142`. Pin this value as `ANCHOR_DEPLOY_BLOCK`. It is the lower bound of
  the search for a lost anchor. At startup, VMS reads the contract code at this block and
  stops when the node does not serve the state of the block.
- **RPC Endpoint**: Use [https://api.avax-test.network/ext/bc/C/rpc](https://api.avax-test.network/ext/bc/C/rpc).
  The node must serve the state of every block from the deploy block, because the search reads the
  storage at past blocks. This endpoint limits `eth_getLogs` to 100 blocks, so VMS reads the log of
  one block only.
- **Do Not Redeploy**: A `CREATE` address depends on the nonce of the deployer, and Fuji state is
  persistent. A redeployment therefore gives a new contract address. Pin the values above instead.

### Test contract on Fuji

A second wallet deployed a second contract for the test profile. Only the test stack signs with
that wallet, because VMS assumes one instance for each wallet. The evaluation stack keeps the
contract above.

- **Address**: `0x1E456a8B089Bd79966Ba03AFe3F8f50Eb9e1e056` (Chain 43113)
- **Deploy Tx**: `0x344875cc69bf218ca77abf8d60df01655a592fa76c5a8b8a73ea213fd6b1c66a`
- **Deploy block**: `60853953`. Pin this value as `ANCHOR_DEPLOY_BLOCK` of the test stack.
- **RPC Endpoint**: the endpoint above.
- **Temporary**: the contract leaves this README, `API.md` and the receipt check when the
  evaluation profile replaces the test profile.

## Key design

- **Three-token ES256 auth**. The service token opens, seals and reads. The user token casts and
  withdraws. The erasure token drives the GDPR sink. All three are verify-only.
- **Merkle anchoring, then a decision digest**. The engine commits the roster at open. It builds
  one leaf for each unit, as `leaf = hash(motion_id, unit_id, weight)`. It adds one policy leaf over
  the threshold and the quorum rule of the motion. The policy leaf freezes the decision rule
  together with the roster. The engine commits the ballots at the seal, as
  `leaf = hash(motion_id, commitment, choice, weight)`, where `commitment = hash(unit_id, salt)`.
  A ballot leaf therefore names no unit. The engine anchors the decision digest at the seal, over
  both roots, the policy, the tally and the outcome. The Merkle root proves which ballots the
  engine counted. It does not prove what the engine counted them as.
- **Independently checkable**. Both tools take one receipt and rebuild the decision digest
  from it offline. `verifier.py` also recovers the signature and compares it to the address that
  `--signer` names. The tool names no address of its own, so the caller obtains one from the
  operator. Given `--rpc`, `--contract` and `--chain-id` together, `verifier.py` reads the anchored digest
  back from the chain. Give `--signer` or the three chain flags, never both.
  `verifier.sh` takes the receipt in `$1`, and takes an optional rpc url, contract address and
  chain id in `$2`, `$3` and `$4`. `verifier.sh` needs no library in any language. It pays for that
  with the signature check. A receipt whose scalars and digest were both rewritten passes
  `verifier.sh` offline. Only the chain read rejects such a receipt.
- **Co-ownership**. A vote belongs to a *unit*. Several users hold one unit, and that unit holds
  one collapsed weight.
- **Determinism**. The live ballot of a unit is the ballot with the highest `seq`. A tie in `cast_at`
  therefore still resolves to one reproducible winner.

## API

| method | path |
| --- | --- |
| POST | /motions/open |
| POST | /motions/{motion_id}/ballots |
| DELETE | /motions/{motion_id}/ballots/{unit_id} |
| POST | /motions/{motion_id}/cancel |
| POST | /motions/{motion_id}/seal |
| GET | /motions/{motion_id}/receipt/{unit_id} |
| GET | /motions/{motion_id}/tally |
| GET | /motions/{motion_id}/roster |
| GET | /motions/{motion_id} |
| PUT | /internal/v1/account-erasures/{event_id} |
| GET | /internal/v1/subjects/{subject_id}/ballots |
| GET | /health |

[API.md](API.md) gives the full request contract and response contract, with every status code.

The service also publishes a generated OpenAPI document at `/openapi.json`, with Swagger UI at `/docs`
and ReDoc at `/redoc`. It publishes these three only where `OPENAPI_ENABLED` is set. The setting
is off by default, and production does not set it.

The project keeps three version numbers, and keeps them independent by design.

- `pyproject.toml` carries the version of the vms package.
- The `version` that FastAPI reports in `/openapi.json` is the version of the API contract. It moves
  when a request shape or a response shape changes.
- `preimage_version` sits on each proof row. The engine hashes it into the digest that the signature
  of that row covers. It names the layout under which the engine built the digest. It moves only
  when the hashing changes, which is far less often than either of the others.

## Running & tests

To run the stack, read the root README and run `make dev`.
To run the test suite, read [SETUP.md](SETUP.md).

## Revision of a running instance

The prod `vms` image carries the commit of `vms/` in the label `org.opencontainers.image.revision`.
Core enables erasure delivery only after every VMS instance that it can reach contains `e39bbfc`
(#151). `revision.sh check` prints the commit of each running `vms` container and tests it.

Run the command from the root of the checkout that built the images, after `git fetch`. The
command reads the history of each commit from that checkout.

```bash
vms/scripts/revision.sh check
```

The command prints one line for each container, with its name and its commit. It exits 0 when every
container passes, and 1 when any container fails.

| Label | Meaning |
| --- | --- |
| `<hash>` | `vms/` matched the commit `<hash>` at the build |
| `<hash>-dirty` | `vms/` held a changed or untracked file at the build |
| `unknown` | the build ran outside `make prod` and `make prod-vms`, or outside a git checkout |
| `dev` | the dev image. The command reads the checkout mounted at `/app` |

The command fails for each of these:

- no running `vms` container
- a label that Buildx replaced, with an exported `BUILDX_GIT_LABELS=1` outside `make`
- a label that is not a clean commit: `-dirty`, `unknown`, a dirty dev checkout or no label
- a commit that does not contain `e39bbfc`

The command reads only the containers of the local Docker engine. Run it on each host.

The command does not check the second condition of #151: every instance uses the dedicated
verification profile.

## Minting a token by hand

Every token in the test suite comes from a pytest fixture. `scripts/mint_token.py` is the same
minting path. There are no default dev keys. Generate them under `infra/keys/`.
The commands run from the monorepo root.

```bash
DC=(docker compose -f docker-compose.base.yml -f docker-compose.dev.yml \
    --env-file .env.example --env-file .env.dev)

"${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
    python scripts/mint_token.py service --private-key-file /keys/service_priv.pem

"${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
    python scripts/mint_token.py erasure --private-key-file /keys/erasure_priv.pem

"${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
    python scripts/mint_token.py user "<sub-uuid>" --private-key-file /keys/user_priv.pem
```

**A full lifecycle by curl**

One motion, one voter, no pytest. Everything is reachable directly on `localhost:8001`,
published by `docker-compose.dev.yml`. `/open` is idempotent on a repeat run against the
same motion id. The identifiers are generated on every run, because the erasure step
strips the roster identity for that subject.

A minted token is valid for four minutes. Paste the block whole, or re-mint if you step
through it one call at a time. Interactive docs need the `/api/vms` prefix, which NGINX
serves. `make dev-vms` starts no NGINX, so the page at `localhost:8001/docs` loads and
its schema URL does not resolve. Read the schema at `localhost:8001/openapi.json`, or run
`make dev` and open `https://localhost:8443/api/vms/docs`.

```bash
DC=(docker compose -f docker-compose.base.yml -f docker-compose.dev.yml \
    --env-file .env.example --env-file .env.dev)

MOTION=$(uuidgen | tr 'A-Z' 'a-z')
SUB=$(uuidgen | tr 'A-Z' 'a-z')
UNIT=$(uuidgen | tr 'A-Z' 'a-z')
EVENT=$(uuidgen | tr 'A-Z' 'a-z')
USER_TOKEN=$("${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
  python scripts/mint_token.py user "$SUB" --private-key-file /keys/user_priv.pem)
SERVICE_TOKEN=$("${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
  python scripts/mint_token.py service --private-key-file /keys/service_priv.pem)
ERASURE_TOKEN=$("${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
  python scripts/mint_token.py erasure --private-key-file /keys/erasure_priv.pem)

curl -sS -w '\n%{http_code}\n' -X POST localhost:8001/motions/open \
  -H "Authorization: Bearer $SERVICE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"id\":\"$MOTION\",\"quorum_basis\":\"headcount\",\"quorum_threshold\":\"0.5\",
      \"threshold\":\"0.5\",\"roster\":[{\"user_id\":\"$SUB\",\"unit_id\":\"$UNIT\",\"weight\":\"1\"}]}"

curl -sS -w '\n%{http_code}\n' -X POST localhost:8001/motions/$MOTION/ballots \
  -H "Authorization: Bearer $USER_TOKEN" -H "Content-Type: application/json" \
  -d "{\"choice\":\"yes\",\"unit_id\":\"$UNIT\"}"

curl -sS -w '\n%{http_code}\n' -X POST "localhost:8001/motions/$MOTION/seal" -H "Authorization: Bearer $SERVICE_TOKEN"
curl -sS -w '\n%{http_code}\n' "localhost:8001/motions/$MOTION/tally" -H "Authorization: Bearer $SERVICE_TOKEN"
curl -sS -w '\n%{http_code}\n' "localhost:8001/motions/$MOTION/receipt/$UNIT" -H "Authorization: Bearer $SERVICE_TOKEN"

curl -sS -w '\n%{http_code}\n' -X PUT "localhost:8001/internal/v1/account-erasures/$EVENT" \
  -H "Authorization: Bearer $ERASURE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"type\":\"core.account-erased.v1\",\"schemaVersion\":1,
      \"subjectId\":\"$SUB\", \"erasedAt\":\"2026-08-11T10:00:00.000Z\"}"
```
