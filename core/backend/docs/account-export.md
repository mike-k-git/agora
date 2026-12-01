# Account export (#124)

The frontend server calls `POST /auth/account-export` with the signed-in
resident's Core bearer token and an empty request. The route derives the subject
from the token. A subject selector in the query or body is rejected.

On `200`, forward the response body and these headers through the frontend's
authenticated server route.

```http
Content-Type: application/json; charset=utf-8
Content-Disposition: attachment; filename="agora-account-export.json"
Cache-Control: private, no-store
```

| JSON field | Contents |
| --- | --- |
| `schema_version`, `exported_at` | Version 1 and an ISO 8601 UTC timestamp. |
| `profile` | Account ID, email, name parts, optional OAuth identity fields, and creation and update timestamps. |
| `memberships` | Current and ended memberships with organisation and unit IDs, role, and dates. Includes notifications addressed to each membership, with their read timestamps (null when unread). |
| `organization_history` | The account's current admin assignments and its own organisation requests. |
| `claimed_invitations` | Invitations linked to this account by a successful claim. |
| `authored_motions` | Motions the account created, with content, status, and lifecycle dates. |
| `motion_status_transitions` | Transitions attributed to the account, including on motions authored by another account. Transition IDs are decimal strings to preserve precision. |
| `unit_ballots`, `unit_ballots_note` | The existing VMS rows and a note explaining that a co-owner may have cast the unit's latest ballot. A unit that cast nothing has null choice and cast time. A withdrawal has choice `withdrawn`. |
| `unit_ballot_motion_statuses` | One entry per returned motion ID. `core_status` is taken from Core's retained roster association, or null when Core has no matching status. |

The nested Core records use camelCase field names. Explicit projections exclude
credentials, hashes, token data, internal review notes, opaque notification payloads, publication fences, and unrelated account
records. Core reads its records in one database snapshot. VMS reads ballots at
request time. The two reads have no common snapshot. A VMS row establishes
neither anchoring nor finality.

Use a generic retry message on `503`. VMS failures, missing configuration,
and lifecycle contention return no attachment. `401` covers an inactive
account or an invalid token. Core rechecks active account status after the VMS
read so an erasure that commits in the meantime prevents the export. Error
responses also carry `Cache-Control: private, no-store`.

Core uses the existing `VMS_URL` and `VMS_SERVICE_PRIVATE_KEY_BASE64` with a
10-second read deadline. The ballot export uses the existing VMS service
contract and is independent of the Core voting activation flag. Core starts a
best-effort confirmation email after handing the prepared file to the HTTP
reply. The email contains no file or access link. Mail failure does not fail
the download.

The Settings export action calls this route. In the evaluation, use a synthetic
account to open the JSON download and show the export and deletion confirmations
in Mailpit. VMS erasure delivery stays off for the demo. The separate
[deployed erasure acceptance](https://github.com/mike-k-git/agora/issues/419)
tracks delivery, the tombstone and preservation of the unit's proof.
