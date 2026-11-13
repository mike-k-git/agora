# Voting application activation

Core now has one opt-in application composition in `voting-application.ts`.
`CORE_VOTING_ENABLED` defaults to false: no voting routes, OpenAPI entries,
workers, signing, database queries or provider requests are added by it.
Publication and existing application services retain their own lifecycle.

With explicit enablement, startup validates every setting before listening.
It registers the accepted ballot and result/receipt adapters, then starts one
parent cadence after HTTP listen. The parent runs OPEN preparation/delivery,
close preparation, SEAL delivery and verified result finalization sequentially.
Children are never started independently. Notification candidate #345 and the
provider model follow-up are not prerequisites or imported runtime components.

## Configuration and ownership gate

Enabling requires all of these environment variables:

- `CORE_VOTING_ENABLED=true`
- `CORE_VOTING_PROFILE_JSON`: complete strict JSON described below
- `CORE_VOTING_RPC_URL`: trusted server-side RPC endpoint
- `VMS_URL`: the single trusted VMS deployment
- `VMS_SERVICE_PRIVATE_KEY_BASE64`: base64 PEM P-256 service signing key
- `VMS_USER_PRIVATE_KEY_BASE64`: distinct base64 PEM P-256 user signing key

The profile contains no endpoints, credentials, clock/transport injection or
finality capability. Unknown fields are rejected. Keys must have different
public material. Invalid enabled configuration fails with a sanitized message.
The disabled path ignores unused profile/key values.

Required profile fields (all numbers are integers):

| Group | Fields and bounds |
| --- | --- |
| root | `cadenceMs` 1..86400000; `stopTimeoutMs` 1..300000 |
| `timeouts` | `openMs`, `sealMs`, `tallyMs`, `ballotMs`, `receiptMs`: 1..239999 |
| `chain` | `chainId`: 31337 or 43113; `contractAddress`, `writerAddress`: validated EVM addresses |
| `proof` | `timeoutMs` 1..120000; `maxResponseBytes` 256..1048576 |
| `capacity` | `prepareOpenBatch`, `openBatch`, `closePage`, `sealPage`, `resultsPage`: 1..100; `maxFrozenUnits`: 1..100000 |
| `delivery` | `openLeaseSeconds`, `openMaxBackoffSeconds`, `sealLeaseSeconds`, `sealMinimumRemainingSeconds`, `sealRetryGapSeconds`: 1..86400 |

Existing constructors additionally enforce compatible lease/request/token
budgets and proof bounds. Passing validation is not acceptance of deployment
values. `tests/helpers/voting-profile.ts` is a synthetic constructor fixture,
not a demo profile. This change supplies no Compose values or deployment defaults.
Fuji finalized acknowledgements remain **false**, with no profile override.

Before enabling a demo: Core/VMS owners agree the profile and deployed chain
addresses/finality behavior; infrastructure matches both signing roles to VMS
verification keys, RPC, migrations and shutdown grace; frontend verifies the
live browser mapping. Demo profile agreement is still pending. No live Anvil,
Fuji or production acceptance is claimed by this PR.

## Shutdown and diagnostics

Stop/drain synchronously close route and transport admission. A shared fetch
gate checks again immediately before dispatch, including after asynchronous
signing. Already dispatched operations retain their actual outcomes. HTTP and
worker completion remain owned by the existing application lifecycle, which
closes the database pool last. Stop timeout does not mean work settled; actual
drain remains separate. A stopped owner cannot restart.

Safe operation logs contain operation, motion ID, elapsed milliseconds and
outcome only. `open` measures the whole OPEN client call, including signing;
`seal_prepare` measures preparation/signing and `seal` measures send/body
completion separately. Their sum excludes the database permission gap between
prepare and send. They are not on-chain finality measurements. Existing durable
OPEN confirmation timestamps remain the evidence for actual voting-window loss.

## Evidence and limits

The application integration test starts the actual Core entrypoint against an
isolated PostgreSQL database and local contract-shaped VMS/RPC fixtures. It
covers OPEN, authenticated cast/change/withdraw/recast, close, SEAL, verified
aggregate, result/discovery/private receipt, foreign-account refusal and shutdown
waiting for an admitted receipt. A separate signing-window assertion proves
stop prevents dispatch after signing resumes.

The seeded motion is historically due with a window longer than one hour and
approximately twelve seconds remaining. This accelerates scheduling coverage;
it is not a fresh 30-minute publication, real provider/chain journey or browser
acceptance. Existing publication minimums and provider protocols are unchanged.
