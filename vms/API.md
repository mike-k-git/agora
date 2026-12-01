# vms HTTP API

API version **0.5.0**, as reported by `/openapi.json`.

This file records the complete external surface of the voting engine. It gives every request shape,
every response shape and every status code that a caller uses. It is written from the routers and
from `app/schemas.py`. A maintainer keeps it in step with them by hand.

The running service also publishes a generated OpenAPI document at `/openapi.json`. Swagger UI is
at `/docs` and ReDoc is at `/redoc`. The service publishes these three only when `OPENAPI_ENABLED`
is true. The setting defaults to false. Therefore this file is the surface that a caller can
always read.

The last section gives the adoption status.

## Routing

In dev, the edge serves vms under `/api/vms/`. Prod's nginx has no route to vms
(`infra/nginx/nginx.prod.conf`; `docker-compose.base.yml` says so at the nginx service): only Core
calls it, over the internal network. In dev, `infra/nginx/nginx.conf` maps `location /api/vms/` to
`proxy_pass http://vms/`. The map removes the prefix. The service therefore receives the paths
below without `/api/vms`. A browser calls `/api/vms/motions/<id>/tally`. The engine handles
`/motions/<id>/tally`.

The engine has three routers: `/motions/*` serves the voting lifecycle. `/internal/v1/account-erasures/*`
serves the GDPR erasure sink. `/internal/v1/subjects/*` serves the data export. `/health` belongs
to none of the three routers.

## Authentication

The engine accepts three bearer tokens, one for each caller class. All three are **ES256** and
**verify-only**. The engine holds only the public keys. The engine cannot mint a token. The code
pins `JWT_ALGORITHMS` to `["ES256"]` as the defence against `alg:none`.

| Token | Typ | Aud | Public key (dev) | Sent by | Guards |
| --- | --- | --- | --- | --- | --- |
| user | `voting-user+jwt` | `cast-withdraw` | `infra/keys/user_pub.pem` | Core, for a resident who votes (`core/backend/src/modules/motions/vms-user-token.ts`) | `POST`/`DELETE` on `…/ballots…` |
| service | `voting-service+jwt` | `open-seal` | `infra/keys/service_pub.pem` | Core | `open`, `seal`, `cancel`, every `GET` under `/motions`, and `GET …/subjects/{subject_id}/ballots` |
| erasure | `voting-erasure+jwt` | `account-erasure` | `infra/keys/erasure_pub.pem` | Core's erasure job | `PUT …/account-erasures/{event_id}` |

Send the token in the header: `Authorization: Bearer <jwt>`.

Every token must carry `exp`, `iss`, `aud` and `sub`. The `typ` header must equal the `typ` of the
policy. `iss` must equal the configured issuer. `aud` must equal the audience of the policy.
The leeway on each time check is 30 s.

The user token carries `iat` as well. Its lifetime is limited. The engine rejects a user token
whose `exp - iat` is more than 300 s. `cast` and `withdraw` take the row lock first. They then
compare `exp + 30 s` against the wall clock again. A token that expires during the request therefore
fails at that second check.

The engine reports two authentication failures:

| Condition | Status | `WWW-Authenticate` |
| --- | --- | --- |
| no `Authorization` header | 401 | `Bearer realm="voting-engine"` |
| invalid signature, claim, `typ`, lifetime or `sub` | 401 | `Bearer realm="voting-engine", error="invalid_token", error_description="The access token is invalid"` |

## Error body

Every `HTTPException` below returns the FastAPI default body, `{"detail": "<string>"}`. FastAPI
itself rejects an invalid request with 422 and the body `{"detail": [{"loc": …, "msg": …,
"type": …}, …]}`. A bad UUID, a decimal out of bounds, an unknown enum value and a missing
field are invalid requests.

Only the erasure body rejects an unknown field. `AccountErased` sets `extra="forbid"`. An unexpected
key there is therefore a 422. `MotionOpen`, `RosterRow` and `BallotCreate` ignore an unknown key. An
open or a cast that carries one succeeds, and the engine drops the key.

The shared motion lookup raises `404 {"detail": "unknown motion"}`. The lookup runs before the body
of any handler, on every `/motions/{motion_id}/…` route.

A lock timeout raises `503 {"detail": "lock is not available"}`. Postgres reports the timeout as
`55P03`. The timeout can occur on `open`, `cast`, `withdraw`, `seal`, `cancel`, and the erasure
route. `lock_timeout` is 3 s. It applies to each lock wait, not to the request.

`open` and the erasure route take one tombstone lock for all subjects, as their first database
statement. `open` takes it in shared mode, which does not block another `open`. The erasure route
takes it in exclusive mode and waits for every `open` in progress. `open` releases the lock before
it anchors.

An erasure waits for the tombstone lock, then for each roster row that another request has locked.
`open` waits for the tombstone lock, then for the motion row before and after the anchor.

## Decimal encoding

A weight is `numeric(10,4)`. A tally is `numeric(18,4)`. A threshold is `numeric(5,4)`. A tally sums
weights. A tally therefore needs more width than any one weight.

A requests may send a decimal as a JSON number or as a string. A response serializes **every** decimal
as a **string at scale 4**, for example `"2.5000"`. The weight fields pass through `canonical_weight`. The
thresholds and the tallies pass through `canonical_decimal`. The two functions are one function under
two names, one name for each group of fields.

## Anchoring errors

`open` and `seal` each write 32 bytes to the chain through the same routine. Each route can
therefore return any error in the table below, in addition to the errors under its own heading.
`open` writes the roster Merkle root. `seal` writes the decision digest.

The status says whether a retry can succeed. 503 says that the caller can retry. 409 and 500 say
that an operator must examine the motion.

The engine sends each chain call to the node once, and each call ends after 3 s. The wait for
the receipt of a write ends after 30 s. An RPC failure is a chain call that ends without an
answer, gets no connection, or gets an HTTP error status. A chain read that gets a JSON-RPC
error from the node also fails with an RPC failure.

On every chain except Anvil (31337), the engine waits until the contract holds the commitment at
the `finalized` block. The engine writes the proof row and returns 200 only after that wait. The
engine waits after its own write and after it adopts an anchor from the chain. On Fuji, a 200 of
`open` or `seal` therefore means a final anchor.

The wait ends after 15 s. The engine then returns `503 anchoring did not complete`. The motion
stays in `anchoring` or `sealing`. A retry finds the anchor and waits again.

| Status | `detail` | Trigger |
| --- | --- | --- |
| 409 | `local commitment does not match on-chain commitment` | the chain already holds a different commitment for this motion and kind |
| 409 | `motion already has a proof row with a different commitment` | the anchor reached the chain, but a stored proof row disagrees with the commitment just computed |
| 409 | `motion was cancelled during anchoring` | a cancel committed before the anchor completed, or the chain holds the roster root at a retry of `open` on a cancelled motion |
| 500 | `local commitment matches on-chain commitment but no Committed log found` | the commitments agree but no `Committed` event exists to source a transaction hash |
| 500 | `anchor transaction reverted` | the contract rejected the write |
| 500 | `proof row conflict but no row found` | the proof insert conflicted and the engine could not read the conflicting row back |
| 500 | `anchor node is on another chain` | the write failed on a node of another chain, and a re-read found no anchor |
| 503 | `anchor wallet has insufficient funds, motion is in '<status>'` | the anchor wallet cannot pay for the write; the motion stays in the named status |
| 503 | `anchoring did not complete, motion is in '<status>'` | the write failed for another reason on a readable chain, and a re-read found no anchor. The engine also returns it when the contract does not hold the commitment at the `finalized` block within 15 s |
| 503 | `chain_unavailable` | a chain read before or after the write fails with an RPC failure, on `open` and on `seal`. The motion keeps its status. The write can still reach the chain |

`anchor wallet has insufficient funds` and `anchoring did not complete` include the status of the
motion at the point of failure. An open reports `anchoring`. A seal reports `sealing`. The caller
therefore learns the state in which the engine left the motion.

A 500 without a `detail` has the plain-text body `Internal Server Error`, not JSON. The engine
returns it for an error that it does not map to a status.

`open` alone returns `motion was cancelled during anchoring`. A seal never meets it, because the
engine refuses a cancel from `sealing`. The engine writes the proof row before it answers. The
chain holds the anchor and cannot undo it. `/roster` therefore serves that motion afterwards.

A retry of `open` on a cancelled motion with no proof row reads the chain. It never writes
to the chain. When the chain holds the roster root, the engine writes the proof row and returns
this detail. Otherwise the engine returns `motion is cancelled`. When that read fails with an
RPC failure, the engine returns `503 chain_unavailable`.

---

## POST /motions/open

Open a motion and anchor its roster. Send a service token. The route is idempotent on `id`.

**Body** (`MotionOpen`):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | UUID | the motion id |
| `threshold` | decimal | `> 0`, `<= 1`, 4 dp |
| `quorum_basis` | enum | `headcount` or `weight` |
| `quorum_threshold` | decimal | `>= 0`, `<= 1`, 4 dp |
| `roster` | array | one or more entries |
| `roster[].user_id` | UUID | the account authorized for the unit |
| `roster[].unit_id` | UUID | the unit that holds the vote |
| `roster[].weight` | decimal | `> 0`, 4 dp |

One account may hold several units. Send one row for each unit, with the same `user_id` and a
different `unit_id`. Several accounts may co-own one unit. Send one row for each account, with the
same `unit_id` and an equal `weight`. The engine rejects a repeated`(user_id, unit_id)` pair on every
call, including an idempotent re-open.

**200** (`TxHash`): `{"tx_hash": "<hex>"}`. A repeated call with the same body returns the same
`tx_hash`.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 422 | `empty roster` | `roster` is `[]` |
| 422 | `duplicate user-unit in roster` | a `(user_id, unit_id)` pair appears twice |
| 422 | `weight mismatch` | two roster rows name one `unit_id` with different weights |
| 409 | `motion exists with different parameters` | `id` is already open with a different `threshold`, `quorum_basis` or `quorum_threshold` |
| 409 | `motion exists with different roster` | `id` is  already open with a roster that differs as a multiset of `(user_id, unit_id, weight)` |
| 409 | `motion is cancelled` | the motion is `cancelled`, and it holds a proof row, or it holds no roster rows, or the chain holds no roster root for it |
| 500 | `roster_weights_disagree` | the stored roster rows for one unit carry different weights |
| 500 * | `could not verify roster digest signature` | the engine signed the roster digest and could not recover its own writer address from the signature |
| 503 | `lock is not available` | tombstone lock or row lock timeout |

\* The engine returns this error before it sends the roster anchor. This request does not write to
the chain. The motion keeps its roster and its status.

This route also returns the [anchoring errors](#anchoring-errors).

The engine runs the three body guards in the order of the table, before any database read. A roster
that has both a duplicate and a weight-mismatch therefore reports `duplicate user-unit in roster`.

The roster comparison counts the rows. It does not deduplicate them. The removal of one of two
erased co-owners of a unit is therefore a 409, and the addition of one is a 409. The comparison
reads the identities after an erasure has replaced them with `NULL`. The engine therefore accepts
the substitution of one erased co-owner for another on the same unit at the same weight. Once
`user_id` is `NULL`, the engine cannot distinguish those rows. The roster commitment covers the unit
and the weight. It does not cover the identity.

The engine accepts a `user_id` that it has already erased. It stores the roster identity of that row
as `NULL`. It logs the open. It does not reject the open.

An erasure that runs during an `open` waits until the `open` commits its roster rows. It then nulls
them. An `open` that waits for an erasure reads the tombstone after the erasure commits. It stores
`NULL` for the subject.

---

## POST /motions/{motion_id}/ballots

Cast or change the ballot for one unit. Send a user token.

**Path:** `motion_id` (UUID).

**Body** (`BallotCreate`):

| Field | Type | Rule |
| --- | --- | --- |
| `choice` | enum | `yes` or `no`. There is no `abstain` and no `withdrawn`. |
| `unit_id` | UUID | required; the unit that the caller casts for |

The caller must hold a roster row for `(motion_id, unit_id)`. Any co-owner casts the single ballot of
the unit. The engine ignores an unknown field in the body.

**201** (`BallotReceipt`): the engine recorded a new ballot or a changed ballot.

```
{ "motion_id": UUID, "unit_id": UUID, "choice": "yes"|"no", "salt": "<hex>", "leaf_hash": "<hex>" }
```

**200**, with same body: the latest live ballot of the unit already carries this `choice`. The engine
writes no new event and returns the existing receipt. This is the co-owner no-op.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the user token fails verification |
| 401 | `invalid_token` | `exp + 30 s` is in the past at the re-check under the lock |
| 403 | `voter is not authorized` | the caller holds no roster row on this motion, and this includes an erased caller |
| 403 | `voter is not authorized for this unit` | the caller holds roster rows on this motion, but none for `unit_id` |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion is not open` | the motion status is not `open` |
| 422 | list | `choice` is invalid, or `unit_id` is missing or malformed |
| 503 | `lock is not available` | row lock timeout |

---

## DELETE /motions/{motion_id}/ballots/{unit_id}

Withdraw the ballot of the unit from the live set. Send a user token. A withdrawn ballot does not
count toward the quorum or the tally. The unit may cast again while the motion is open.

**Path:** `motion_id` (UUID), `unit_id` (UUID). Send no body.

**204**: the engine recorded the withdrawal, or the engine had nothing to do. The unit has no live
ballot, or the latest ballot of the unit is already `withdrawn`. Both cases return 204.

**Errors:** the same set as cast. These are 401 in both forms, 403 in both details, 404 `unknown motion`,
409 `motion is not open` and 503 `lock is not available`.

---

## POST /motions/{motion_id}/cancel

Record that Core cancelled a motion. Send a service token. The route is idempotent. It reads no
chain and it anchors nothing.

**Path:** `motion_id` (UUID). Send no body.

**204**: no body. A second cancel of a `cancelled` motion also returns 204.

The route admits `anchoring`, `open` and `cancelled`. It takes the row lock before it reads the
status. The engine therefore refuses a cancel that arrives while a seal transitions, and
never writes one over that transition.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion is sealing or sealed` | the status is `sealing` or `sealed` |
| 503 | `lock is not available` | row lock timeout |

A cancelled motion keeps what it already held. `/roster` still serves the frozen roster when the
cancel followed the anchor. `open` on it returns 409 and never writes to the chain. When the anchor
reached the chain and the proof row did not reach the database, `open` writes the proof row first.
"Anchoring errors" describes that case. No route moves the motion back to `open`.

A cancel before the outcome of `open` is known can leave an anchor on the chain with no proof row.
An `open` attempt is unresolved after a timeout, a connection failure or any 503 except the
funds 503, because its transaction can reach the chain. The caller therefore retries
`open` until the engine returns 200, `409 motion is cancelled` or
`409 motion was cancelled during anchoring`. Only then does the caller send `cancel`. A
`503 anchor wallet has insufficient funds` proves only that its own request did not broadcast.
The caller sends `cancel` at once only when no older `open` attempt is unresolved.

---

## POST /motions/{motion_id}/seal

Stop the voting, compute the outcome, and anchor the decision digest. Send a service token. The
route is idempotent.

**Path:** `motion_id` (UUID). Send no body.

**200** (`TxHash`): `{"tx_hash": "<hex>"}`. A second seal of a `sealed` motion reads the roster
anchor from the chain again. The engine compares the stored root and the rebuilt roster with that
anchor. It returns the stored `decision.anchored_tx` only when both match.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion is not open` | the status is not one of `sealed`, `open`, `sealing` |
| 409 | `no_roster_commitment` | the chain does not hold the roster anchor of an `open`, `sealing` or `sealed` motion, for example after a chain reset. A retry of `open` does not repair it, because `open` returns the stored hash and does not read the chain. Core handles it as `operator`, a correction to contract v2 ([#212 comment 6248507228](https://github.com/mike-k-git/agora/issues/212#issuecomment-6248507228)) |
| 409 | `roster_diverged_from_anchor` | the roster rebuilt from the database does not hash to the on-chain anchor. This includes a change to `threshold`, `quorum_basis` or `quorum_threshold` after `open`, because the anchored tree commits to them. |
| 500 | `roster_weights_disagree` | the stored roster rows for one unit carry different weights |
| 500 | `ballot_weight_disagrees` | a live ballot holds a weight that the anchored roster does not hold for its unit, or a unit that the anchored roster does not hold |
| 500 | `no_roster_row` | the chain holds an anchor but the database holds no `RosterCommitment` |
| 500 | `stored_anchor_disagrees` | the stored `merkle_root` does not equal the on-chain anchor |
| 500 | `decision does not exist for sealed motion` | the status is `sealed` and no `Decision` row exists |
| 500 * | `could not verify decision digest signature` | the engine signed the decision digest and could not recover its own writer address from the signature |
| 503 | `lock is not available` | row lock timeout |
| 503 | `chain_unavailable` | an RPC failure in the read of the roster anchor. The motion keeps its status. "Anchoring errors" lists the same detail for a chain read before or after the write |

\* The engine returns this error before it sends the decision anchor. This request does not write
to the chain. The motion stays in `sealing`.

`seal` compares the roster and the live ballots before it writes `sealing`. A failed comparison
leaves the status that `seal` read.

This route also returns the [anchoring errors](#anchoring-errors).

---

## GET /motions/{motion_id}/receipt/{unit_id}

Get the ballot of one unit and its Merkle inclusion path into the sealed root. Send a service
token. The route serves sealed motions only.

**Path:** `motion_id` (UUID), `unit_id` (UUID).

**200** (`Receipt`):

```
{
  "motion_id": UUID,
  "unit_id": UUID,
  "choice": "yes"|"no",
  "weight": "<decimal string, 4 dp>",
  "salt": "<hex>",
  "leaf_index": int,
  "leaf_count": int,
  "merkle_path": ["<hex>", …],
  "signed_decision": {
    "primitive": "<hex>",
    "signature": "<hex>",
    "preimage_version": int
  },
  "sealed_root": "<hex>",
  "roster_root": "<hex>",
  "threshold": "<decimal string, 4 dp>",
  "quorum_basis": "weight"|"headcount",
  "quorum_threshold": "<decimal string, 4 dp>",
  "tally_yes": "<decimal string, 4 dp>",
  "tally_no": "<decimal string, 4 dp>",
  "quorum_met": bool,
  "outcome": "passed"|"failed"|"no_quorum"
}
```

`leaf_index` and `leaf_count` describe the ballot leaf set only. The policy leaf of the roster tree
is not in this tree.

The nine fields from `sealed_root` to the end are the values that the decision digest covers.
A caller can therefore rebuild `signed_decision.primitive` from the receipt alone, and can then
compare it against the signature.

`signed_decision.signature` is the **secp256k1** signature of the anchor wallet over that digest,
under an EIP-191 envelope. It is not ES256. ES256 is the algorithm of the three bearer tokens
above, and those tokens have no relation to the anchor wallet.

Verification against the chain needs the contract address. The receipt does not carry that address,
by design. See **What you need first** below.

A unit whose last event was a withdrawal has no live ballot. `/receipt` therefore answers `404 unit
never voted or withdrew`.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 404 | `unit never voted or withdrew` | the unit has no live ballot in the sealed set |
| 409 | `motion is not sealed` | the status is not `sealed` |
| 500 | `decision does not exist for sealed motion` | the motion is sealed and no `Decision` exists |
| 500 | `roster root does not exist for sealed motion` | the motion is sealed and no `RosterCommitment` exists for the decision |
| 500 | `rebuilt and provided root do not match` | the leaves rebuilt from the database do not hash to the stored sealed root |
| 500 | `could not verify decision digest signature` | the digest rebuilt from the stored row does not verify against the stored signature |

---

## GET /motions/{motion_id}/tally

Get the outcome. Send a service token. The route serves sealed motions only.

**Path:** `motion_id` (UUID).

**200** (`TallyResponse`):

```
{
  "motion_id": UUID,
  "outcome": "passed"|"failed"|"no_quorum",
  "tally_yes": "<decimal string, 4 dp>",
  "tally_no": "<decimal string, 4 dp>",
  "quorum_met": bool,
  "sealed_root": "<hex>",
  "leaf_count": int,
  "anchored_tx": "<hex>",
  "sealed_at": "<ISO 8601 with offset>",
  "signed_decision": {
    "primitive": "<hex>",
    "signature": "<hex>",
    "preimage_version": int
  },
  "roster_root": "<hex>",
  "threshold": "<decimal string, 4 dp>",
  "quorum_basis": "weight"|"headcount",
  "quorum_threshold": "<decimal string, 4 dp>"
}
```

`signed_decision` covers every field above except `anchored_tx`, `sealed_at` and `leaf_count`. A
caller rebuilds the digest from ten of those fields, from `signed_decision.preimage_version`, and
from the constant `kind`. Recipe 1 lists those twelve members. The caller then recovers the signer
from `signed_decision.signature`. A signature therefore attests `outcome`, the two tallies and
`quorum_met`, and a caller can check that signature. The same digest is the value anchored under
`SEALED_ROOT`, so the chain holds it as well.

This route does not prove that the tallies match the ballots. Such a proof needs the ballot set,
and no public route publishes the ballot set. A caller learns that the engine committed to this
outcome before the anchor. A caller does not learn that the engine counted correctly. `/receipt`
gives the proof for one ballot.

The engine verifies the stored signature on every read of this route. It answers 500 rather than
serve a decision that it cannot verify. It never signs at read time. The signature that it serves
is the signature that it wrote at seal. Before the signature check, the engine rebuilds the ballot
root from the live ballots on every read. It returns 500 when the rebuilt root differs from
`sealed_root`.

`sealed_root` commits to the set of leaves, so it determines `leaf_count`. `leaf_count` equals the
`leaf_count` of each receipt of the motion. It counts only ballot leaves: one for each unit with
a live ballot. Co-owners count once, and a withdrawal does not count.

**Errors:** 401; 404 `unknown motion`; 409 `motion is not sealed`; 500 `decision does not exist
for sealed motion`; 500 `roster root does not exist for sealed motion`;
500 `rebuilt and provided root do not match`; 500 `could not verify decision digest signature`.

---

## GET /motions/{motion_id}/roster

Get the frozen roster, collapsed to one row for each unit. The engine rebuilds the roster and
compares it against the stored roster root before it returns the response. Send a service token.
This route does not read the chain. The on-chain comparison happens at the `seal`.

**Path:** `motion_id` (UUID).

**200** (`RosterResponse`):

```
{
  "motion_id": UUID,
  "frozen_at": "<ISO 8601 with offset>",
  "entries": [ { "unit_id": UUID, "weight": "<decimal string, 4 dp>" }, … ],
  "roster_root": "<hex>",
  "signature": "<hex>",
  "preimage_version": int,
  "threshold": "<decimal string, 4 dp>",
  "quorum_basis": "weight"|"headcount",
  "quorum_threshold": "<decimal string, 4 dp>"
}
```

`/roster` carries `signature` over `roster_digest`, and carries `preimage_version`. Both are flat fields.
This route has no nested `signed_decision`.

The three policy scalars are inputs to the policy leaf. Publication of the three scalars is
therefore what lets a caller rebuild the roster root without help.

`entries` never carries `user_id`. The roster roster reads of the engine are pseudonymous, by unit.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion was not opened` | the status is not one of `open`, `sealing`, `sealed`, `cancelled` |
| 409 | `motion was not opened` | the motion is `cancelled` and holds no `RosterCommitment`, because the cancel preceded the anchor |
| 500 | `no commitment for a motion` | no `RosterCommitment` row exists and the motion is not `cancelled` |
| 500 | `roster_weights_disagree` | the stored roster rows for one unit carry different weights |
| 500 | `rebuilt and provided root do not match` | the roster rebuilt from the database does not hash to the stored root |
| 500 | `could not verify roster digest signature` | the digest rebuilt from the stored row does not verify against the stored signature |

---

## GET /motions/{motion_id}

Get the lifecycle status. The response also carries a best-effort on-chain check while a transition
is incomplete. Send a service token.

**Path:** `motion_id` (UUID).

**200** (`MotionState`):

```
{
  "motion_id": UUID,
  "motion_status": "anchoring"|"open"|"sealing"|"sealed"|"cancelled",
  "anchored_tx": "<hex>" | null,
  "on_chain": bool | null
}
```

`anchored_tx` reads from `Decision` for the statuses `sealing` and `sealed`. It reads from `RosterCommitment`
for the other statuses. It is `null` until the anchor lands.

The engine populates `on_chain` for the statuses `anchoring` and `sealing` only. `on-chain` stays `null`
when the chain read fails.

**Errors:** 401; 404 `unknown motion`.

---

## PUT /internal/v1/account-erasures/{event_id}

Record a GDPR erasure and null the `user_id` of the subject on every roster row. Send an erasure
token. The route is idempotent on `event_id`.

**Path:** `event_id`, a lowercase and hyphenated UUID. An uppercase UUID is a 422.

**Body** (`AccountErased`, camelCase field names, extra fields forbidden):

| Field | Type | Rule |
| --- | --- | --- |
| `type` | string | exactly `core.account-erased.v1` |
| `schemaVersion` | int | exactly `1` |
| `subjectId` | UUID | lowercase and hyphenated |
| `erasedAt` | string | `YYYY-MM-DDTHH:MM:SS.sssZ`, and a real datetime |

**204**: the engine recorded the erasure, or the request is a replay of the same `event_id` with
identical fields. On a replay the engine runs the roster nulling again and returns 204. After the
204, the roster rows do not contain the subject id. A later or replayed `open` stores `NULL` for
the subject.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the erasure token fails verification |
| 409 | `subject_already_erased` | the engine already erased the subject under a different `event_id` |
| 409 | `event_id_conflict` | this `event_id` exists with different field values |
| 422 | `list` | `event_id` or `subjectId` is not canonical. `msg` is `Value error, uuid must be lowercase and hyphenated` |
| 422 | `list` | the shape of `erasedAt` is wrong. `msg` is `Value error, timestamp must be formatted as 2026-08-11T10:00:00.000Z` |
| 422 | `list` | the shape of `erasedAt` is right and the value is impossible. `msg` is `Value error, timestamp must be valid date time` |
| 422 | `list` | `type` or `schemaVersion` is wrong, or the body carries an extra field |
| 503 | `lock is not available` | tombstone lock timeout, or row lock timeout during the roster nulling |

The hash-anchored vote survives an erasure. The engine nulls `roster_entry.user_id` only. It does not
change the unit, the weight of the unit, or any ballot leaf.

---

## GET /internal/v1/subjects/{subject_id}/ballots

Get the unit ballots of one subject, for the data export of Core. Send a service token.

**Path:** `subject_id`, a lowercase and hyphenated UUID. An uppercase UUID is a 422.

**200** (`SubjectBallots`):

```
{
  "unit_ballots": [
    {
      "motion_id": UUID,
      "unit_id": UUID,
      "weight": "<decimal string, 4 dp>",
      "choice": "yes"|"no"|"withdrawn" | null,
      "cast_at": "<ISO 8601 with offset>" | null
    },
    …
  ]
}
```

The list holds one row for each roster row of the subject, in `motion_id`, `unit_id` order. It also
holds the rows of a motion in `anchoring` or `cancelled`, because `open` writes the roster before
it anchors. `weight` is the roster weight of the unit. A row holds the latest ballot event of the
unit. A co-owner of the unit may have cast it. After a withdrawal, `choice` is `withdrawn` and
`cast_at` is the time of the withdrawal. A unit without a ballot has a `null` `choice` and
`cast_at`.

The list is empty when no roster row holds the subject. After an erasure, the roster rows do not
hold the subject, so the list is empty. The ballot events of the unit stay. The engine reads the
rows at request time, in one statement. All the rows therefore come from one snapshot. The route
does not take a lock.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification, or the caller sends a user or erasure token |
| 422 | `list` | `subject_id` is not canonical. `msg` is `Value error, uuid must be lowercase and hyphenated` |

---

## GET /health

The route needs no token.

**200**: `{"status": "ok"}`. **503**: `{"detail": "vms-db unreachable"}`. The `SELECT 1` probe failed.

---

## Enumerations

| Enum | Values |
| --- | --- |
| `quorum_basis` | `headcount`, `weight` |
| `motion_status` | `anchoring`, `open`, `sealing`, `sealed`, `cancelled` |
| cast `choice` (request) | `yes`, `no` |
| ballot `choice` (response) | `yes`, `no`, `withdrawn` |
| `outcome` | `passed`, `failed`, `no_quorum` |

---

## Verifying a decision

This section gives three recipes. Recipe 1 and recipe 2 check a receipt from `/receipt`. Recipe 3
checks the roster from `/roster`. Recipe 2 is the only recipe that reads the chain.

Recipe 1 needs keccak and secp256k1 for the signature. Recipe 2 and recipe 3 need `sha256` only.

### What you need first

Get three values before you start. The service gives none of them. The three values are the
**chain id**, the **anchor contract address**, and the address that `writer()` returns from that contract.
Ask the operator of the deployment for all three.

| Deployment | Chain id | Contract |
| --- | --- | --- |
| local (`make dev`) | 31337 | `0x5FbDB2315678afecb367f032d93F642f64180aa3` |
| Avalanche Fuji | 43113 | `0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` |

The receipt does not carry the address, by design. A receipt that named the contract would let the
service name a contract that the service controls. The service could then write any digest into
that contract and satisfy its own check. Such a chain read proves nothing.

The chain id is necessary for the same reason. Anvil gives the same deterministic address on
every local chain. An address alone therefore does not identify a deployment.

`writer()` has the selector `0x453a2abc`. It returns the one address from which the contract accepts
a write. Recover a signature to this address. Never recover a signature to an address that arrived
in a response.

### 1 – Rebuild the decision digest

`signed_decision.primitive` is the `sha256` of twelve ABI-encoded values, in this order.

| # | Value | ABI type |
| --- | --- | --- |
| 1 | `motion_id` | `bytes32` |
| 2 | kind – `1` for the seal slot | `uint8` |
| 3 | `signed_decision.preimage_version` | `uint16` |
| 4 | `roster_root` | `bytes32` |
| 5 | `sealed_root` | `bytes32` |
| 6 | `threshold` | `uint64` |
| 7 | `quorum_basis` | `bytes32` |
| 8 | `quorum_threshold` | `uint64` |
| 9 | `tally_yes` | `uint64` |
| 10 | `tally_no` | `uint64` |
| 11 | `quorum_met` | `bool` |
| 12 | `outcome` | `bytes32` |

All twelve types have a fixed width. The encoding is therefore simple. It is twelve 32-byte words
in sequence, 384 bytes in total. It has no offset and no length prefix.

Four conversions cover the whole table.

- A **uuid** is its 16 raw bytes, with NUL padding on the right to 32 bytes.
- An **enum value** is its UTF-8 bytes, with NUL padding on the right to 32 bytes. `"headcount"` gives
  `68656164636f756e74` and then 46 zeros.
- A **decimal** is a string with exactly four fractional digits. Multiply it by 10^4 and write the
  result as an integer. `"2.5000"` becomes `25000`.
- A **bool** is one word that holds `0` or `1`.

Three rules govern that decimal. A verifier that skips one of the three accepts a receipt that this
engine never produced.

Reject a string that does not match `^[0-9]+\.[0-9]{4}$`. The scale is always four. The engine does
not produce a value with three fractional digits or with five.

Parse the number. Never delete the separator. Deletion of the `.` from `"250.00"` also gives
`25000`. A receipt that shows `"250.00"` then verifies against a signature that covers `"2.5000"`.
The digest cannot distinguish the two values.

Reject a scaled value of 2^64 or more. Rows 6, 8, 9 and 10 are `uint64` words. A larger value has no
encoding there.

Hash those 384 bytes with `sha256`. The result must equal `signed_decision.primitive`.

Now check the signature. `signed_decision.signature` is 65 bytes of secp256k1 over the EIP-191
envelope of the digest. That envelope is `keccak("\x19Ethereum Signed Message:\n32" || digest)`.
Recover the signer and compare it to `writer()`.

Recover against the digest that you rebuilt. Do not recover against the `primitive` that the response
gave you. A genuine `signed_decision` on a receipt with fabricated tallies recovers to the correct
signer. Only the rebuild ties that signature to these numbers.

Recipe 2 catches one class of failure that recipe 1 cannot catch. `verifier.sh` makes no signature
check, because a shell pipeline has no secp256k1. The chain read is the check that a
dependency-free verifier makes instead.

This recipe needs keccak and secp256k1. Recipe 2 needs neither.

`preimage_version` is row 3 of the table, and not a note beside the table, because it is inside the
hash. Today one version exists. After a second version exists, rebuild each digest under the
version that its own receipt carries. The current layout does not reproduce an older digest.

#### Worked example

This example uses a sealed motion with a two-unit roster. One unit holds the weight `2.5000` and
voted yes. The other unit holds `1.0000` and did not vote. `/tally` returns:

```json
{
  "motion_id": "a11ed189-d332-4163-8362-3e76ed33c249",
  "outcome": "passed",
  "tally_yes": "2.5000",
  "tally_no": "0.0000",
  "quorum_met": true,
  "sealed_root": "bc4d6d77e8d074e2b520f265add66726c4689ee35f2ef5e2fa00c6989f86e895",
  "leaf_count": 1,
  "anchored_tx": "8c7ac4644620c8e4e88185a62b35a7642c02b80fa9e57a9fbf285a60e8160ddd",
  "sealed_at": "2026-09-09T22:52:54.729993Z",
  "signed_decision": {
    "primitive": "54ccc83c5f37e8242053a7cb0a1e443a5678638a12526c9d0b33f938dcf5aa55",
    "signature": "abb672e229b3c56f7e433966539d6e508402b3e2deff9bb30e0101178f03644675fc5d6627b11f4e612c357ca9560ce09d89a6fef44c5b88ed9f2d44bc8e1f661c",
    "preimage_version": 1
  },
  "roster_root": "ff5c7ae7c833085492adaacff92bfa2ab59e3db8363fe3b8a0b7a4c4b51a35f1",
  "threshold": "0.5000",
  "quorum_basis": "weight",
  "quorum_threshold": "0.5000"
}
```

Those values encode to twelve words, one word for each row of the table above:

```
a11ed189d332416383623e76ed33c24900000000000000000000000000000000   motion_id
0000000000000000000000000000000000000000000000000000000000000001   kind = 1
0000000000000000000000000000000000000000000000000000000000000001   preimage_version
ff5c7ae7c833085492adaacff92bfa2ab59e3db8363fe3b8a0b7a4c4b51a35f1   roster_root
bc4d6d77e8d074e2b520f265add66726c4689ee35f2ef5e2fa00c6989f86e895   sealed_root
0000000000000000000000000000000000000000000000000000000000001388   threshold        5000
7765696768740000000000000000000000000000000000000000000000000000   quorum_basis     "weight"
0000000000000000000000000000000000000000000000000000000000001388   quorum_threshold 5000
00000000000000000000000000000000000000000000000000000000000061a8   tally_yes        25000
0000000000000000000000000000000000000000000000000000000000000000   tally_no         0
0000000000000000000000000000000000000000000000000000000000000001   quorum_met       true
7061737365640000000000000000000000000000000000000000000000000000   outcome          "passed"
```

That is 384 bytes. `sha256` over them gives
`54ccc83c5f37e8242053a7cb0a1e443a5678638a12526c9d0b33f938dcf5aa55`, which is
`signed_decision.primitive`.

Recovery of `signed_decision.signature` over the EIP-191 envelope of that digest gives
`0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`. That address is what `writer()` returns from the local
contract.

This is the whole rebuild in `bash`. It uses `printf`, `xxd` and `sha256sum` only:

```sh
M=a11ed189-d332-4163-8362-3e76ed33c249
RR=ff5c7ae7c833085492adaacff92bfa2ab59e3db8363fe3b8a0b7a4c4b51a35f1
SR=bc4d6d77e8d074e2b520f265add66726c4689ee35f2ef5e2fa00c6989f86e895
word() { printf '%-64s' "$(printf '%s' "$1" | xxd -p)" | tr ' ' '0'; }
{
  printf '%-64s' "${M//-/}" | tr ' ' '0'
  printf '%064x' 1
  printf '%064x' 1
  printf '%s' "$RR"
  printf '%s' "$SR"
  printf '%064x' 5000
  word weight
  printf '%064x' 5000
  printf '%064x' 25000
  printf '%064x' 0
  printf '%064x' 1
  word passed
} | xxd -r -p | sha256sum | cut -d' ' -f1
```

### 2 – Read the anchor back

That digest is the value on the chain. One `eth_call` to `commitments(bytes32,uint8)` gets it.
The selector is `0x4a50fef1`:

```
data = x4a50fef1
      || <motion_id: 16 raw bytes, right-padded with NUL to 32>
      || <kind: 1, as a 32-byte big-endian integer>
```

The call returns one 32-byte word. Compare it to the digest that you rebuilt. Read a mismatch as
follows:

- All zeros. The slot is empty, so nobody sealed this motion on this chain.
- `0x` and nothing more. No contract exists at that address. Check the address before you draw
  another conclusion.
- Any other value that is not your digest. The chain and the receipt disagree.

**This is the recipe that needs no library, in any language.** The whole dependency list is `sha256`,
some hex padding and one JSON-RPC POST. `vms/verifier.sh` does it with `xxd`, `sha256sum`, `jq` and `curl`.

This is also the only recipe that a forged receipt cannot satisfy. The slot accepts one write only,
and the address that you call did not come from the receipt.

#### Worked example

This example reads the seal of motion `ad42c6e5-c68e-4601-9a12-e6e937fd0d4b` on Fuji.
`vms/receipt-example.json` holds a receipt of that motion from a Fuji run (#414). The call goes to
the public Fuji RPC, at the `finalized` block:

```sh
M=ad42c6e5-c68e-4601-9a12-e6e937fd0d4b
SUBJ=$(printf '%-64s' "${M//-/}" | tr ' ' '0')
DATA="0x4a50fef1${SUBJ}$(printf '%064x' 1)"

curl -s -X POST https://api.avax-test.network/ext/bc/C/rpc -H 'content-type: application/json' -d "{
  \"jsonrpc\": \"2.0\", \"id\": 1, \"method\": \"eth_call\",
  \"params\": [{
    \"to\": \"0x44B93c194EEa884bf963f19298f5E7F939DCc1B9\",
    \"data\": \"$DATA\"
  }, \"finalized\"]
}"
```

```json
{"jsonrpc":"2.0","id":1,
 "result":"0x1c6854f90832da19efbc81eeaeec70c75e9d64ae86c71c7487c4cef3d2d50325"}
```

The word after `0x` is the `signed_decision.primitive` of that receipt. The whole toolchain is
`curl`, `printf` and `tr`. It needs no library, no ABI encoder and no key material.

On Anvil of `make dev`, the same call goes to `http://localhost:8545` and
`0x5FbDB2315678afecb367f032d93F642f64180aa3`, at the `latest` block. Anvil starts with an empty
chain at each start. Only a motion that this chain sealed therefore gives a digest. A slot without
a write returns `0x` and 64 zeros.

### 3 – Rebuild the roster root

`/roster` publishes everything that a caller needs to rebuild the root that the engine anchored at
the open. The roster slot holds that root **raw**, with no digest around it. In this it differs from
the seal slot.

Build one leaf for each entry, with the prefix `0x02`:

```
leaf = sha256(0x02 || motion_id || unit_id || weight)
```

The encoding here differs from recipe 1. Each uuid goes in as its 36-character text form. `weight`
goes in as the 4-decimal string that the response returned. Everything is UTF-8 text. Nothing here
is raw bytes.

Then build **one** policy leaf, with the prefix `0x03`:

```
leaf = sha256(0x03 || motion_id || threshold || quorum_basis || quorum_threshold)
```

This leaf is text as well. Both decimals carry 4 decimal places. `quorum_basis` goes in exactly as
published.

This leaf is not one of the `entries` of the response. The tree therefore holds one leaf more than
the roster holds units. That extra leaf freezes the decision rule together with the roster. If a
policy of a motion changes after the open, the tree no longer hashes to the anchored root. `seal`
then answers `409 roster_diverged_from_anchor`.

Sort all the leaves as byte strings. Then fold them in pairs:

```
node = sha256(0x01 || left || right)
```

When a level holds an odd number of nodes, the last node moves to the next level unchanged. The
single node at the top is the root. It must equal `roster_root` in the response, and it must equal
the value in the roster slot, which is `kind 0`.

`signature` covers `roster_digest`. `roster_digest` uses the same construction as recipe 1, over
`motion_id`, kind `0`, `preimage_version`, and `roster_root`, and under the same EIP-191 envelope. It is a
flat field, and not a nested `signed_decision`, because no tally exists to commit to yet

---

## Adoption status

- **Eight Core clients, on nine routes.** Core calls the engine from `core/backend/src/modules/`:
  `auth/vms-erasure-client.ts` (`PUT …/account-erasures/{event_id}`, with the erasure token),
  `motions/vms-open-client.ts` (`open`), `motions/vms-seal-client.ts` (`seal`),
  `motions/vms-state-client.ts` (`GET /motions/{motion_id}`), `motions/vms-tally-client.ts`
  (`/tally`), `motions/vms-ballot-client.ts` (`cast` and `withdraw`),
  `motions/vms-receipt-client.ts` (`/receipt`) and `auth/export-unit-ballots.ts` (the subject
  ballots route). Core does not call `cancel` or `/roster` yet. The shapes above are the
  declaration of the engine. `contracts/vms/0.5.0/` holds the cases that Core and VMS share.
- **Breaking changes in #119** (issue #36), against the previous engine surface: withdrawal moved
  from `DELETE /motions/{motion_id}/ballots` to `DELETE /motions/{motion_id}/ballots/{unit_id}`,
  and `BallotCreate` gained a required `unit_id`. The engine keeps no compatibility route. The old
  cast shape is 422. The old withdrawal path answers **405**, not 404, because the cast route still
  owns `/motions/{motion_id}/ballots` and only the method does not match.
- **Provider coverage:** `vms/tests/test_api_declaration.py` pins two things. It pins that the served
  version equals the **0.5.0** declared above. It pins the 405 on the retired withdrawal path.
  `test_open.py`, `test_ballot.py`, `test_seal.py`, `test_cancel.py`, `test_erasure.py`,
  `test_lifecycle.py`, `test_state.py`, `test_subject_ballots.py`, `test_openapi_gate.py`
  and `test_health.py` pin the status codes on the paths that they exercise. The provider test of
  `contracts/vms/0.5.0/` pins the whole response of every case. Not every `detail` string above has
  a test. `unknown motion` is documented from the code, and not from a test. The roster and receipt
  500s have cases in `contracts/vms/0.5.0/motions-roster/` and `motions-receipt/` (`500-*.json`).

---

## Version history

- **0.5.0** (amended by #382) – A chain read that gets a JSON-RPC error from the node fails with
  an RPC failure. `seal` returns `503 chain_unavailable` for it on the roster read. Previously it
  returned 500. On every chain except Anvil, `open` and `seal` also return `503 chain_unavailable`
  for it on the finality read. Previously they returned 500. The paths, the bodies and the other
  statuses do not change.
- **0.5.0** (amended by #331) – The engine adds `GET /internal/v1/subjects/{subject_id}/ballots`
  for the data export of Core. The other paths, bodies and statuses do not change.
- **0.5.0** (amended by #299) – After an RPC failure of a chain read before or after the write,
  `open` returns `503 chain_unavailable`, as `seal` does. A retry of `open` on a cancelled motion
  returns it where it returned 500. A failed write on a node of another chain returns
  `500 anchor node is on another chain` with a JSON body, where it returned plain text. The
  paths, the success bodies and the statuses of the other answers do not change.
- **0.5.0** (amended by #297) – `/tally` verifies the sealed root before the signature, as
  `/receipt` does. A row with another `sealed_root` gets
  `500 rebuilt and provided root do not match` on both routes. Both routes load the `Decision` row
  and the roster root first, then verify the sealed root and the signature. The paths, the
  bodies and the statuses do not change.
- **0.5.0** (amended by #281) – On every chain except Anvil, `open` and `seal` return 200 only
  after the contract holds the commitment at the `finalized` block. The engine also writes the
  proof row only after that point. After 15 s, both routes return
  `503 anchoring did not complete`. The motion stays in `anchoring` or `sealing`. A retry of
  `open` on a cancelled motion can also return that 503. The paths, the bodies and the statuses
  do not change.
- **0.5.0** (amended by #256) – `seal` compares the weight of each live ballot with the anchored
  roster before it writes `sealing`. `seal` gains `500 ballot_weight_disagrees`. A failed
  comparison leaves the status that `seal` read. The paths do not change.
- **0.5.0** (amended by #231) – `/tally` gains `leaf_count`, the number of units with a live
  ballot. After the signature check, `/tally` rebuilds the ballot root on every read and
  compares it with `sealed_root`. `/tally` gains `500 rebuilt and provided root do not match`.
  The paths do not change.
- **0.5.0** (amended by #155) – The engine sends each chain call once and ends it after 3 s.
  After an RPC failure of a chain read before or after the write, `open` returns the 503
  `anchoring did not complete`, and `seal` returns `chain_unavailable`. Before, both returned
  500. After the same failure on a retry of `open` on a cancelled motion, `open` returns 500. After
  a failed write on a node of another chain, `open` and `seal` return 500. The paths, the bodies
  and the statuses do not change.
- **0.5.0** (amended by #94) – `open` and the erasure route take one tombstone lock. After the 204
  of an erasure, the roster rows do not contain the subject id. A later `open` stores `NULL` for
  it. A wait for the tombstone lock can return `503 lock is not available`. A cast and an erasure
  for one subject with two units on one motion do not deadlock any more. The paths, the bodies and
  the statuses do not change.
- **0.5.0** (amended by #135) – An erasure token carries `typ` `voting-erasure+jwt` and is signed
  with its own key. `/openapi.json` names the `ErasureToken` scheme on the erasure route.
  VMS does not start when the erasure policy shares its `typ` or its key with the service
  policy. The paths, the bodies and the statuses do not change.
- **0.5.0** (#33) – `POST /motions/{motion_id}/cancel` records a terminal `cancelled` status,
  admitted from `anchoring`, `open`, and `cancelled`. `open` gains `409 motion is cancelled` and
  `409 motion was cancelled during anchoring`. `/roster` serves a motion cancelled after its anchor
  and answers 409 for one cancelled before it. A retry of `open` on a cancelled motion
  adopts a roster root that the chain already holds. It never broadcasts. Non-breaking: no existing
  shape changes.
- **0.4.0** (#34) – `Receipt.signed_root` becomes `signed_decision`, with holds `primitive`, `signature` and
  `preimage_version`. The receipt carries nine more fields, one for each value that the decision
  digest covers. `/tally` gains `signed_decision`, `roster_root` and the three policy scalars.
  `/roster` gains the policy, the roster root and its signature. The value anchored under `SEALED_ROOT`
  becomes the decision digest, and no longer the sealed Merkle root. The tallies widen to
  `numeric(18,4)`. Three error `detail` strings rename `root` to `commitment`.
- **0.3.0** – (#119) - withdrawal moves to `DELETE /motions/{motion_id}/ballots/{unit_id}`, and
  `BallotCreate` gains a required `unit_id`. This is a breaking change. See **Adoption status** for the
  405.
- **0.2.0** – records that the contract had moved since 0.1.0, and nothing more precise. The motion
  status enum was reworked and `GET /motions/{motion_id}` landed. Both happened while 0.1.0 stayed
  in place.
- **0.1.0** – the first declared surface.
