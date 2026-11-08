# B07 Core result and receipt candidates

The projection, access rules and errors were accepted on [#276](https://github.com/mike-k-git/agora/pull/276#issuecomment-6644994987). Tests compose the candidate using the repository, service, provider client and HTTP plugin. Application registration is a separate rollout step.

All routes use Core bearer authentication and derive the actor from it. Paths take UUIDs. Request bodies and query fields are rejected. Responses carry `Cache-Control: private, no-store` and `Vary: Authorization`.

## GET /motions/:motionId/result

The current motion metadata visibility rule applies. The response comes from the immutable aggregate, matching SEAL evidence and frozen roster. Example response:

```json
{
  "motionId": "11111111-1111-4111-8111-111111111111",
  "status": "CLOSED_YES",
  "outcome": "passed",
  "tallyYes": "2.0000",
  "tallyNo": "1.0000",
  "passingThreshold": "0.5000",
  "quorumBasis": "headcount",
  "quorumThreshold": "0.5000",
  "quorumMet": true,
  "eligibleUnitCount": 4,
  "eligibleWeight": "4.0000",
  "ballotUnitCount": 3,
  "anchor": { "status": "withheld" }
}
```

Portable consumer JSON examples live in [`tests/fixtures/motion-result/`](../tests/fixtures/motion-result/): `passed.json`, `failed.json`, `no-quorum.json` and `receipt-units.json`. Core parses them with the route response schemas in `result-contract-fixtures.test.ts`. Frontend consumers can read these files without extracting Markdown.

The other pairs are `failed/CLOSED_NO` and `no_quorum/CANCELLED_NO_QUORUM`. Weights and thresholds are exact four-decimal strings. Counts are safe integers. Ballot count is retained live ballot leaves, an unsigned observation. Public hash and explorer link require separate canonical transaction binding.

## GET /motions/:motionId/receipt/:unitId

The active account must have frozen authorization for the requested unit. Co-owners with frozen authorization may read the same receipt. Current tenure and administrator standing alone grant no receipt access.

The response contains exactly `receipt`, `anchored_tx`, `chain_id`, `contract` and `writer`. The nested receipt keeps VMS API 0.5.0 fields. The existing frontend three-unit receipt vector exercises the same envelope and its odd-node Merkle proof in Core. `anchored_tx` comes from the matching retained SEAL evidence and is an unsigned locator for browser verification. The trusted deployment profile must match the retained chain, contract, writer and block tag.

Core captures authority and evidence in a bounded lifecycle transaction, completes it, then uses a service token for one bounded provider request. The deadline covers signing, headers and the body. Core rechecks active account, frozen authority and evidence after the request, including for missing-ballot responses. The final read determines which side of a concurrent erasure may return a receipt. The receipt must match the target, frozen weight, retained count, roots, aggregate fields and signature, and pass the existing digest/signature recipes and Merkle inclusion.

## GET /motions/:motionId/receipt-units

The caller must be active and either have motion visibility or hold a frozen roster authorization. A missing motion or a caller with neither kind of access receives the same `403 access_refused`. With finalized evidence, a caller who can see the motion but has no frozen authorization receives `200` with `{"unitIds":[]}`.

The response lists only the caller's frozen unit UUIDs, once each in ascending UUID order. Former tenures retain access while their frozen authorization remains. Current tenure and administrator standing alone grant no entries. Discovery reads the same finalized evidence as the result route and reports pending or cancelled states in the same way. Unavailable evidence maps to `503 result_unavailable`.

```json
{
  "unitIds": [
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333"
  ]
}
```

Discovery makes no VMS request and reveals neither ballot participation nor receipt availability. The receipt download still checks authority independently. See the [frontend agreement on #314](https://github.com/mike-k-git/agora/issues/314#issuecomment-6662119613).

## Failure mapping

| Status | Body | Condition |
| --- | --- | --- |
| 400 / 401 | Generic `detail` | Validation or authentication |
| 403 | `refused/access_refused` | Absent target or insufficient authority |
| 409 | `refused/result_pending` | Pending result, including recoverable `SEAL_FAILED` |
| 409 | `refused/no_result` | Definitive cancellation without a result |
| 404 | `refused/no_receipt` | Exact VMS missing-ballot 404 for an authorized finalized receipt |
| 503 | `operator/result_unavailable` | Invalid result evidence, including legacy terminal rows without aggregates |
| 503 | `operator/receipt_unavailable` | Receipt provider, evidence, profile or database failure |

Structured errors use exactly `{ "outcome": "...", "errorCode": "..." }`. A VMS unknown-motion 404 maps to receipt unavailable. Result failure and pending states never become zero totals.

## Composition

Use `createResultReceiptRepository` with the shared Core pool and lifecycle timeouts. Supply `createVmsReceiptClient` with the server VMS base URL, existing service-signing key and a bounded timeout. Construct `createResultReceiptService` with those dependencies and the trusted profile, then explicitly register `motionResultReceiptRoutes` with the Core auth service in candidate acceptance tests. A separate activation review should check deployment configuration and frontend consumer behavior.
