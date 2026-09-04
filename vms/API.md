# vms HTTP API

API version **0.3.0**, as reported by `/openapi.json`.

The complete external surface of the voting engine: every request shape, response shape and
status code a caller builds against. It is written from the routers and `app/schemas.py` and is
kept in step with them by hand. The running service also publishes a generated OpenAPI document
at `/openapi.json`, with Swagger UI at `/docs` and ReDoc at `/redoc`, but only where `OPENAPI_ENABLED`
is true – the setting defaults to false, so this file is the surface a caller can always read.

Adoption status is in the last section.

## Routing

The edge serves vms under `/api/vms/`. `infra/nginx/nginx.conf` maps `location /api/vms/` to
`proxy_pass http://vms/`, which strips the prefix, so the service sees the paths below with no
`/api/vms` on the front. A browser calls `/api/vms/motions/<id>/tally`; the engine handles
`/motions/<id>/tally`.

Two routers: `/motions/*` for the voting lifecycle and `/internal/v1/account-erasures/*` for the
GDPR erasure sink. `/health` sits outside both.

## Authentication

Three bearer tokens, one per caller class. All are **ES256, verify-only** – the engine holds
only the public keys and cannot mint a token. `JWT_ALGORITHMS` is pinned to `["ES256"]` in code
as the `alg:none` defence.

| Token | Sent by | Guards |
| --- | --- | --- |
| user | a resident voting | `POST`/`DELETE` on `…/ballots…` |
| service | Core | `open`, `seal`, and every `GET` under `/motions` |
| erasure | Core's erasure job | `PUT …/account-erasures/{event_id}` |

Header: `Authorization: Bearer <jwt>`.

Every token must carry `exp`, `iss`, `aud`, `sub`. The `typ` header must equal the policy's
`typ`. `iss` must equal the configured issuer; `aud` must equal the policy's audience. Leeway on
time checks is 30 s.

The user token carries `iat` as well and its lifetime is bounded: `exp - iat` above 300 s is
rejected. `cast` and `withdraw` re-check `exp + 30 s` against the wall clock after taking the row
lock, so a token that expires mid-request fails there too.

Failures:

| Condition | Status | `WWW-Authenticate` |
| --- | --- | --- |
| no `Authorization` header | 401 | `Bearer realm="voting-engine"` |
| signature, claim, `typ`, lifetime or `sub` invalid | 401 | `Bearer realm="voting-engine", error="invalid_token", error_description="The access token is invalid"` |

## Error body

FastAPI's default: `{"detail": "<string>"}` for every raised `HTTPException` below. Request
validation – bad UUID, decimal out of bounds, unknown enum, missing field – is FastAPI's own 422
with `{"detail": [{"loc": …, "msg": …, "type": …}, …]}`.

Only the erasure body rejects unknown fields. `AccountErased` sets `extra="forbid"`, so an
unexpected key there is a 422. `MotionOpen`, `RosterRow` and `BallotCreate` ignore unknown keys,
so an open or a cast carrying one succeeds and the key is dropped.

`404 {"detail": "unknown motion"}` is raised by the shared motion lookup before any handler body
runs, on every `/motions/{motion_id}/…` route.

`503 {"detail": "lock is not available"}` is raised wherever a row lock times out (Postgres
`55P03`) – on `open`, `cast`, `withdraw`, `seal` and the erasure route.

## Decimal encoding

Weights and tallies are `numeric(10,4)`; thresholds are `numeric(5,4)`. Requests may send a JSON
number or a string. Responses serialize every decimal as a **string at scale 4** (`"2.5000"`),
canonicalized through `canonical_weight` for the fields that pass through it (`Receipt.weight`,
`RosterEntryRead.weight`).

## Anchoring errors

`open` and `seal` both write a root to the chain through the same routine, so both can return
any of the following in addition to the errors listed under their own headings. The status
depends on whether a retry can succeed: 503 says retry, 409 and 500 say a human must look.

| Status | `detail` | Trigger |
| --- | --- | --- |
| 409 | `local root does not match on-chain root` | the chain already holds a different root for this motion and kind |
| 409 | `motion already has a proof row with a different root` | the anchor landed, but a stored proof row disagrees with the root just computed |
| 500 | `local root matches on-chain root but no Committed log found` | the roots agree but no `Committed` event exists to source a transaction hash |
| 500 | `anchor transaction reverted` | the contract rejected the write |
| 500 | `proof row conflict but no row found` | the proof insert conflicted and the conflicting row then could not be read back |
| 503 | `anchor wallet has insufficient funds, motion is in '<status>'` | the anchor wallet cannot pay for the write; the motion is left in the named status |
| 503 | `anchoring did not complete, motion is in '<status>'` | the write failed for any other reason and no anchor was found on a re-read |

The two 503 details interpolate the motion's status at the point of failure – `anchoring` for an
open, `sealing` for a seal – so the caller can see what state the motion was left in.

---

## POST /motions/open

Open a motion and anchor its roster. Service token. Idempotent on `id`.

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

One account may hold several units – several rows with the same `user_id`, different `unit_id`.
Several accounts may co-own one unit – several rows with the same `unit_id`, equal `weight`. A
repeated `(user_id, unit_id)` pair is rejected on every call, including an idempotent re-open.

**200** (`TxHash`): `{"tx_hash": "<hex>"}`. A repeat call with the same body returns the same
`tx_hash`.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 422 | `empty roster` | `roster` is `[]` |
| 422 | `duplicate user-unit in roster` | a `(user_id, unit_id)` pair appears twice |
| 422 | `weight mismatch` | two roster rows name one `unit_id` with different weights |
| 409 | `motion exists with different parameters` | `id` already open with a different `threshold`, `quorum_basis` or `quorum_threshold` |
| 409 | `motion exists with different roster` | `id` already open with a roster that differs as a multiset of `(user_id, unit_id, weight)` |
| 503 | `lock is not available` | row lock timeout |

This route also returns the [anchoring errors](#anchoring-errors).

The three body guards run in the order listed, before any database read, so a roster that is
both duplicated and weight-mismatched reports `duplicate user-unit in roster`.

The roster comparison counts rows rather than deduplicating them, so dropping or adding one of
two erased co-owners of a unit is a 409. It compares identities after erasure has replaced them
with `NULL`, so substituting one erased co-owner for another on the same unit at the same weight
is accepted – once `user_id` is `NULL` the engine cannot tell those rows apart, and the roster
commitment covers unit and weight, not identity.

A `user_id` that has already been erased is accepted and its roster identity is stored as `NULL`;
the open is logged, not refused.

---

## POST /motions/{motion_id}/ballots

Cast or change the ballot for one unit. User token.

**Path:** `motion_id` (UUID).

**Body** (`BallotCreate`):

| Field | Type | Rule |
| --- | --- | --- |
| `choice` | enum | `yes` or `no` – no `abstain`, no `withdrawn` |
| `unit_id` | UUID | required; the unit the caller is casting for |

The caller must hold a roster row for `(motion_id, unit_id)`. Any co-owner casts the unit's
single ballot. Unknown fields in the body are ignored.

**201** (`BallotReceipt`): a new or changed ballot.

```
{ "motion_id": UUID, "unit_id": UUID, "choice": "yes"|"no", "salt": "<hex>", "leaf_hash": "<hex>" }
```

**200**, same body: the unit's latest live ballot already carries this `choice`. No new event is
written and the existing receipt is returned. This is the co-owner no-op.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the user token fails verification |
| 401 | `invalid_token` | token `exp + 30 s` is in the past, re-checked under the lock |
| 403 | `voter is not authorized` | caller holds no roster row on this motion at all, an erased caller included |
| 403 | `voter is not authorized for this unit` | caller holds roster rows on this motion, but none for `unit_id` |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion is not open` | motion status is not `open` |
| 422 | list | `choice` invalid, `unit_id` missing or malformed |
| 503 | `lock is not available` | row lock timeout |

---

## DELETE /motions/{motion_id}/ballots/{unit_id}

Withdraw the unit's ballot from the live set. User token. A withdrawn ballot stops counting
toward quorum and tally, and the unit may cast again while the motion is open.

**Path:** `motion_id` (UUID), `unit_id` (UUID). No body.

**204**: withdrawal recorded, or nothing to do – the unit has no live ballot, or its latest
ballot is already `withdrawn`. Both return 204.

**Errors:** the same set as cast – 401 (both forms), 403 in both details, 404 `unknown motion`,
409 `motion is not open`, 503 `lock is not available`.

---

## POST /motions/{motion_id}/seal

Freeze voting, compute the outcome, anchor the sealed root. Service token. Idempotent.

**Path:** `motion_id` (UUID). No body.

**200** (`TxHash`): `{"tx_hash": "<hex>"}`. Re-sealing a `sealed` motion returns the stored
`decision.anchored_tx`.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 503 | `chain_unavailable` | the on-chain roster-anchor read times out (3 s) or the chain is unreachable |
| 409 | `motion is not open` | status is not one of `sealed`, `open`, `sealing` |
| 409 | `no_roster_commitment` | the on-chain roster anchor is zero – the motion was never opened on chain |
| 409 | `roster_weights_disagree` | stored roster rows for one unit carry different weights |
| 409 | `roster_diverged_from_anchor` | the roster rebuilt from the database does not hash to the on-chain anchor |
| 500 | `no_roster_row` | the chain has an anchor but the database has no `RosterCommitment` |
| 500 | `stored_anchor_disagrees` | the stored `merkle_root` does not equal the on-chain anchor |
| 500 | `decision does not exist for sealed motion` | status is `sealed` with no `Decision` row |
| 503 | `lock is not available` | row lock timeout |

This route also returns the [anchoring errors](#anchoring-errors).

---

## GET /motions/{motion_id}/receipt/{unit_id}

One unit's ballot plus its Merkle inclusion path into the sealed root. Service token. Sealed
motions only.

**Path:** `motion_id` (UUID), `unit_id` (UUID).

**200** (`Receipt`):

```
{
  "motion_id": UUID,
  "unit_id": UUID,
  "choice": "yes"|"no"|"withdrawn",
  "weight": "<decimal string, 4 dp>",
  "salt": "<hex>",
  "leaf_index": int,
  "leaf_count": int,
  "merkle_path": ["<hex>", …],
  "signed_root": { "root": "<hex>", "signature": "<hex>" }
}
```

`leaf_index` and `leaf_count` describe the ballot leaf set only. `signed_root.signature` is the
anchor wallet's ES256 signature over the 32-byte sealed root.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 404 | `unit never voted or withdrew` | the unit has no live ballot in the sealed set |
| 409 | `motion is not sealed` | status is not `sealed` |
| 500 | `decision does not exist for sealed motion` | sealed with no `Decision` |
| 500 | `rebuilt and provided root do not match` | the leaves rebuilt from the database do not hash to the stored sealed root |

---

## GET /motions/{motion_id}/tally

The outcome. Service token. Sealed motions only.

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
  "anchored_tx": "<hex>",
  "sealed_at": "<ISO 8601 with offset>"
}
```

This response carries no signature. `outcome`, the tallies and `quorum_met` are attested by
nothing a caller can check without trusting the engine; issue #34 closes that.

**Errors:** 401; 404 `unknown motion`; 409 `motion is not sealed`; 500 `decision does not exist
for sealed motion`.

---

## GET /motions/{motion_id}/roster

The frozen roster, collapsed to one row per unit, rebuilt and checked against the stored
roster root before it is returned. Service token. This route does not read the chain; the
on-chain comparison happens at `seal`.

**Path:** `motion_id` (UUID).

**200** (`RosterResponse`):

```
{
  "motion_id": UUID,
  "frozen_at": "<ISO 8601 with offset>",
  "entries": [ { "unit_id": UUID, "weight": "<decimal string, 4 dp>" }, … ]
}
```

`entries` never carries `user_id` – the engine's roster reads are pseudonymous by unit.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the service token fails verification |
| 404 | `unknown motion` | no such `motion_id` |
| 409 | `motion was not opened` | status is not one of `open`, `sealing`, `sealed` |
| 500 | `no commitment for a motion` | no `RosterCommitment` row |
| 500 | `roster_weights_disagree` | stored roster rows for one unit carry different weights |
| 500 | `rebuilt and provided root do not match` | the roster rebuilt from the database does not hash to the stored root |

---

## GET /motions/{motion_id}

Lifecycle status, plus a best-effort on-chain check while a transition is in flight. Service
token.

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

`anchored_tx` reads from `Decision` for `sealing` and `sealed`, from `RosterCommitment`
otherwise, and is `null` until the anchor lands. `on_chain` is populated only for `anchoring` and
`sealing`, and stays `null` if the chain read fails.

**Errors:** 401; 404 `unknown motion`.

---

## PUT /internal/v1/account-erasures/{event_id}

Record a GDPR erasure and null the subject's `user_id` on every roster row. Erasure token.
Idempotent on `event_id`.

**Path:** `event_id` – a lowercase, hyphenated UUID. Uppercase is 422.

**Body** (`AccountErased`, camelCase field names, extra fields forbidden):

| Field | Type | Rule |
| --- | --- | --- |
| `type` | string | exactly `core.account-erased.v1` |
| `schemaVersion` | int | exactly `1` |
| `subjectId` | UUID | lowercase and hyphenated |
| `erasedAt` | string | `YYYY-MM-DDTHH:MM:SS.sssZ`, a real datetime |

**204**: recorded, or a replay of the same `event_id` with identical fields – the replay re-runs
the roster nulling and returns 204.

**Errors:**

| Status | `detail` | Trigger |
| --- | --- | --- |
| 401 | `Unauthorized` | no `Authorization` header |
| 401 | `invalid_token` | the erasure token fails verification |
| 409 | `subject_already_erased` | the subject is already erased under a different `event_id` |
| 409 | `event_id_conflict` | this `event_id` exists with different field values |
| 422 | `list` | `event_id` or `subjectId` not canonical – `msg` is `Value error, uuid must be lowercase and hyphenated` |
| 422 | `list` | `erasedAt` shape wrong – `msg` is `Value error, timestamp must be formatted as 2026-08-11T10:00:00.000Z` |
| 422 | `list` | `erasedAt` shape right, value impossible – `msg` is `Value error, timestamp must be valid date time` |
| 422 | `list` | `type` or `schemaVersion` wrong, or an extra field |
| 503 | `lock is not available` | row lock timeout during the roster nulling |

The hash-anchored vote survives an erasure. Only `roster_entry.user_id` is nulled; the unit, its
weight and every ballot leaf are untouched.

---

## GET /health

No auth.

**200**: `{"status": "ok"}`.
**503**: `{"detail": "vms-db unreachable"}` – the `SELECT 1` probe failed.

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

## Adoption status

- **One consumer, on one route.** Core calls the erasure sink from
  `core/backend/src/modules/auth/vms-erasure-client.ts`, which `PUT`s to
  `/internal/v1/account-erasures/{event_id}`. Nothing calls the motion routes – no Core or
  frontend code casts, withdraws, opens, seals or reads a tally. Those shapes are the engine's
  declaration, not a negotiated agreement, and no separate vms↔Core contract document or ADR
  exists for them – this file is that record.
- **Breaking changes in #119** (issue #36), against the previous engine surface: withdrawal moved
  from `DELETE /motions/{motion_id}/ballots` to `DELETE /motions/{motion_id}/ballots/{unit_id}`,
  and `BallotCreate` gained a required `unit_id`. No compatibility route is kept. The old cast
  shape is 422. The old withdrawal path answers **405**, not 404, because the cast route still
  owns `/motions/{motion_id}/ballots` and only the method fails to match.
- **To confirm with Core when a ballot client is built:** the cast and withdraw request and path
  shapes above, and whether `/tally` needs the decision signature (#34) before Core reads it. A
  reply on #34 or a new issue decides the second.
- **Provider coverage:** `vms/tests/test_api_declaration.py` pins that the served version
  equals the **0.3.0** declared above and the 405 on the retired withdrawal path.
  `test_open.py`, `test_ballot.py`, `test_seal.py`, `test_erasure.py`, `test_lifecycle.py`,
  `test_state.py`, `test_openapi_gate.py` and `test_health.py` pin the status
  codes on the paths they exercise. Not every `detail` string above is asserted: the anchoring
  details, the 401 bodies, `unknown motion`, and the roster and receipt 500s are documented from
  the code, not from a test.
