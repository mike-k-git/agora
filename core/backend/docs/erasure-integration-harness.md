# Live erasure integration acceptance (#132 / #151)

Run `pnpm test:erasure-integration` from `core/backend`. This opt-in suite is not
included in `pnpm test` or `pnpm test:db` and fails before connecting if its
explicit isolated-service settings are missing. It changes only Core-owned test
code; infrastructure setup and VMS internals remain with their owners.

## Prerequisites

- Disposable **separate** Core and VMS PostgreSQL databases whose names end in
  `_test`, with migrations applied. They must contain no users, motion commands,
  erasure events, VMS motions or tombstones. No other senders or users may run
  against these databases during the test.
- A live VMS instance using that test VMS database, containing #149 and configured
  with the accepted distinct user/service/erasure verification profiles. Verify
  the running image revision or actual mounted checkout as agreed on #151/#152;
  a successful harness does not itself certify deployment provenance.
- An isolated funded test chain and deployed anchor contract. The test casts
  ballots and seals two motions, so anchoring must work. Do not point it at a real
  governance deployment or a production chain.
- Three test-only P-256 private keys matching the provider public-key files.
  The user key is used solely by the test to mint provider voter credentials.
- A VMS database observation connection with SELECT access. The harness forces
  its provider connection read-only; it never inserts/updates provider state,
  acquires provider lock hooks, resets databases or disables triggers.

Core executes the production auth routes with Fastify injection, real password
hashing/auth repositories and its real PostgreSQL database. Production outbox
workers are constructed explicitly inside the test and send HTTP to real VMS.
Normal application delivery settings stay disabled. This verifies routing and
delivery behavior, not an external Core deployment, frontend, gateway or scheduler.

## Environment

Supply these through your local shell/secret mechanism (never commit key values):

| Variable | Meaning |
| --- | --- |
| `ERASURE_INTEGRATION_ISOLATED=true` | Explicitly acknowledge dedicated disposable services. |
| `TEST_DATABASE_URL` | Core test database, `postgresql://…/…_test`. |
| `VMS_INTEGRATION_DATABASE_URL` | Read-only observation connection to the **same test database used by live VMS**, using a normal PostgreSQL URL, not `postgresql+asyncpg`. |
| `VMS_INTEGRATION_URL` | Reachable VMS base URL, including any gateway prefix if used. |
| `VMS_SERVICE_PRIVATE_KEY_BASE64` | Test OPEN/SEAL signer. |
| `VMS_ERASURE_PRIVATE_KEY_BASE64` | Dedicated test erasure signer. |
| `VMS_INTEGRATION_USER_PRIVATE_KEY_BASE64` | Test-only voter signer. |

Apply Core migrations separately with `DATABASE_URL` pointing at the Core test
database. Apply VMS migrations and start its isolated instance using existing
owner-approved tooling. The harness deliberately does not create or reset shared
infrastructure. Typecheck is included in `pnpm typecheck` through the existing
`tests/**/*.ts` inclusion.

## Acceptance flow

1. Register and log in through real Core auth routes; create a synthetic owner of
   two units and freeze three motion snapshots in Core.
2. Deliver the first two OPEN commands with the real worker/client. Cast provider
   ballots, seal one motion through its documented service-authenticated API,
   and record its tally, voter receipt and roster commitment.
3. Claim the third OPEN and hold its HTTP dispatch after Core has durably recorded
   permission. This is a deterministic **old sender paused before HTTP** case.
4. Call Core account erasure, verify pseudonymization and immutable event enqueue,
   then deliver through the real fenced erasure worker. Check the provider
   tombstone has the original event identity and timestamp.
5. Requeue that delivered event through the production repository/service and
   verify exact replay succeeds without changing event payload or tombstone ID.
6. Resume the old OPEN and replay all three OPEN payloads. Assert every copied
   subject link is null, all frozen units/weights and Core snapshots remain
   unchanged, and original provider receipts still agree.
7. Assert the erased subject receives generic provider `403` when attempting to
   replace its pre-erasure YES with NO. Then seal that motion after erasure and
   assert its tally and unit receipt return `200`, outcome `passed`, YES `1.0000`,
   NO `0.0000` and quorum met; the receipt retains the original unit, YES choice
   and weight `1.0000`.
8. Assert Core rejects the old auth/refresh session and the artifacts of the motion
   sealed before erasure remain unchanged. Both sealing-before-erasure and
   sealing-after-erasure preserve the counted ballot.

This harness does not pause VMS **inside** its tombstone-read/roster-write
transaction. Those deterministic provider orderings and lock-contention/deadlock
tests remain #149's VMS acceptance evidence. The direct provider SEAL call is
fixture preparation, not a claim that Core SEAL delivery is implemented.

## Results and cleanup

The test reports motion IDs and the immutable erasure event ID, never passwords,
tokens or private keys. Preserve the test result together with the running VMS
revision/profile verification and configuration evidence when reporting #151.
Synthetic rows remain for inspection, even on failure. Stop services and destroy
their disposable database volumes with your test orchestration afterward. A
second run needs fresh databases; the harness will not purge immutable history.
Passing acceptance does not change `ERASURE_DELIVERY_ENABLED` in any deployment.

## Initial local verification

Verified against the VMS source at main `63c6313` (which contains #149), built
with `vms/Dockerfile.prod`, separate PostgreSQL 18 test databases, three generated
test keypairs and a fresh Anvil/Anchors deployment. The running container's
`queries.py`, `routers/erasure.py` and `routers/motion.py` hashes matched the
checkout. This is local test evidence, not evidence about another deployment.

- Live acceptance: **1 passed**, with actual anchoring, Core route injection,
  real workers and VMS HTTP requests.
- Negative control: rerunning against the retained test data failed at the fresh
  Core database guard before fixture creation or provider HTTP calls.
- Core unit/API suite: **183 passed**; production/test TypeScript checks passed.
- Core migrations deployed and schema drift check passed on the isolated Core DB.

The temporary test orchestration and credentials are outside the repository and
are removed after verification. The harness itself retains no environment values
or credentials in source.

## Post-erasure sealing review verification (2026-10-07)

The expanded harness passed against unchanged VMS source inherited from main
`63c6313`, built with the production Dockerfile, separate fresh PostgreSQL 18
test databases and a fresh Anvil/Anchors deployment. The three provider
implementation hashes checked above matched the running container. Synthetic
user/service/erasure signing keys were generated and retained only in the
temporary orchestration process memory.

- Live acceptance: **1 passed**, including sealing after erasure and rejected NO
  replacement: tally and receipt returned `200`, `passed`, YES `1.0000`, NO
  `0.0000`, quorum met, and the original unit's YES receipt with weight `1.0000`.
- The existing sealed-before-erasure artifact comparison also passed.
- Retained-data negative control rejected the second run at the fresh Core
  database guard.
- Production/test TypeScript checks, Core migration deployment and schema drift
  check passed.
- Standard unit/database suites and full-stack smoke were not rerun for this
  focused harness-only follow-up; the expanded live acceptance uses real
  databases, provider HTTP and anchoring.

The isolated containers, database volumes and network were removed after the
run. This evidence does not authorize activation of another deployment.
