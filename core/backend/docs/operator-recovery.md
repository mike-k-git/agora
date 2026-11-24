# Core delivery recovery: operator runbook (#165)

Use this after repairing the cause of a stuck Core-to-VMS delivery. Recovery
puts an existing job back in line for its normal worker. The #210 `cancel-motion`
action can instead complete a proven no-dispatch motion cancellation locally, or
queue CANCEL intent. The recovery command itself sends nothing. The OPEN and
SEAL workers run on deployments with opt-in voting enabled.

## Who runs this

A deployment operator with permitted server/container execution and Core database
credential access. Deployment/host permissions are the gate, not an application
login. This is separate from organization administrators, residents and the narrow
application superuser who reviews organization requests. The CLI has no HTTP
route and accepts no caller-supplied operator name, UID/GID or resident token.

## Words and identifiers

| Word | Meaning |
| --- | --- |
| job | One durable delivery record in Core, not a motion/account itself |
| kind `open` | Request to open/reconcile a motion using frozen roster/policy; use the **command UUID**, not the motion UUID |
| kind `erasure` | Account-erasure event to deliver; use the **event UUID**, not the subject UUID |
| worker | Core background delivery process; the recovery tool never dispatches |
| `pending` | Queued, scheduled for retry or leased/in flight; inspect scheduling and lease fields |
| `blocked` | Automatic delivery stopped; a repaired cause may justify operator requeue |
| `delivered` | Core recorded VMS acceptance |
| `duplicate` | Historical erasure state, eligible for explicit replay; not proof of accepted exact delivery |
| requeue | Move a blocked supported job back to pending |
| replay-erasure | Schedule the original already-delivered/historical-duplicate erasure again |
| request UUID | Name of one recovery decision, reused only to retry that same full request |

Current consumers do not create DUPLICATE erasures. In particular, today's
`409 subject_already_erased` is operator-required and can indicate **another
event identity**. Do not reinterpret it as delivered or invent a new event.

## Before starting

1. Repair the underlying configuration/provider failure first.
2. Log in to the permitted server and start in the repository root.
3. Use the release containing this tool and its Core migration. Normal Compose
   startup runs `core-migrate` before `core-backend`.
4. Paste the helpers for the actual stack into this terminal. They use only the
   existing container environment; do not paste or print connection strings.
   `with-secrets.sh` loads the database URL that Vault gives core-backend: a
   command started with `exec` does not get it otherwise.

Production:

```sh
dc() { docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod "$@"; }
recovery() { dc exec -T core-backend sh /usr/local/bin/with-secrets.sh node dist/commands/outbox-recovery.js "$@"; }
```

Development (`make dev`):

```sh
dc() { docker compose -f docker-compose.base.yml -f docker-compose.dev.yml --env-file .env.example --env-file .env.dev "$@"; }
recovery() { dc exec -T core-backend sh /usr/local/bin/with-secrets.sh pnpm exec tsx src/commands/outbox-recovery.ts "$@"; }
```

Production has the compiled Node program and no pnpm. Development runs the
sources and does not need a possibly stale/missing `dist` build. Check the helper:

```sh
recovery --help
```

Help lists `list`, `inspect`, `requeue`, `replay-erasure`, `inspect-motion` and
`cancel-motion` in a release containing the #210 schema/implementation.

## Cancel an expired motion where voting never opened (#210)

This is not ordinary admin cancellation or an automatic cleanup. Use only the
reviewed synthetic-data release and its new migration; no real-data legacy
disposition is implemented. Obtain the motion UUID from the operator investigation
(motion discovery/condition events are deferred):

```sh
MOTION_ID='paste-motion-uuid-here'
recovery inspect-motion --id "$MOTION_ID"
```

Read `status`, `expired`, `confirmation`, `route` and `fence`. Cancellation requires
expired PUBLISHED with no timely confirmation, conflicting admin/SEAL intent or
unknown historical receipt. Copy the exact returned SHA-256 fence and create one
request UUID for this decision:

```sh
recovery cancel-motion --id "$MOTION_ID" --request-id 'paste-new-request-uuid-here' \
  --expected-fence 'paste-inspected-fence-here' --reason-code voting_never_opened
```

Preserve those exact arguments for an uncertain-reply retry. Identical replay is
deduplicated, including concurrent calls; changed actor/reason/fence/target or
cross-action reuse of a request ID refuses. `state_changed` means inspect again
and reconsider the decision, not force it. The fence is never a lease token.

- `route: local` completes cancellation with a NULL Core-user journal actor and
  trusted operator execution audit. It leaves immutable admin metadata untouched.
  No OPEN attempt may ever have dispatched; claimed workers are durably stopped.
- `route: remote` records a pending CANCEL only, not completed cancellation. It
  preserves OPEN receipt/history and waits for a separately implemented sender
  with the accepted older-OPEN reconciliation safeguards. No CANCEL sender is
  activated here. Never clear history, forge a provider acknowledgement or infer
  safety from lease expiry/BLOCKED/401.

The result contains motion/request IDs, route and `alreadyApplied`, not a result
or provider receipt. Before completed cancellation the accepted evaluation display
may remain "Finalising results"; after local completion it is ordinary cancelled
with no result. See [implementation boundaries](open-confirmation-first-slice.md).

## Retry a blocked job

### 1. Discover jobs without opening the database

```sh
recovery list
```

This defaults to blocked OPEN/erasure jobs, at most 50 per page. It returns:

```json
{"ok":true,"result":{"items":[{"kind":"erasure","jobId":"<event-uuid>","status":"blocked","attemptCount":3,"lastErrorCode":"http_500"}],"nextCursor":null}}
```

Every item contains exactly those five metadata fields. Unknown/legacy error
text is replaced with null using the same allowlist as inspection. No payload,
subject, lease token or account identity is returned. Empty `items` means no
matching jobs in this read snapshot.

Optional filters and bounded pagination:

```sh
recovery list --kind erasure --limit 100
recovery list --limit 50 --after-kind erasure --after-id '<nextCursor.jobId>'
```

Replace both cursor values with `result.nextCursor.kind` and `.jobId`. Keep the
same kind/status filters for every page. Limit is a canonical integer 1..100;
both cursor options must appear together. Ordering is kind then UUID, ascending;
kind disambiguates equal IDs in the two tables. A non-null cursor means more
matching rows existed at that page's snapshot; null means the page exhausted it.
Pages do not reserve jobs or form a long-lived snapshot: workers can change state
between pages. Inspect the selected job before deciding to mutate it.

### 2. Inspect the chosen job

Set these variables from the selected item, replacing the quoted example ID:

```sh
KIND=erasure
JOB_ID='paste-job-uuid-here'
recovery inspect --kind "$KIND" --id "$JOB_ID"
```

Use `kind` from discovery. `not_found` can mean the right ID was used under the
wrong kind. Read `status`, `attemptCount` and `lastErrorCode`:

- Status must be blocked for requeue.
- Keep the current attempt count for the expected-value fence below.
- The error must fit the repaired failure. Null means no recognized code is
  exposed, not necessarily that the old value was free text.

Inspection also gives scheduling, lease presence/activity/expiry, receipt
presence and dispatching/unresolved/legacy attempt counts. It exposes no payload,
subject, ballot, roster, token or raw exception.

Nonzero historical OPEN uncertainty is not a requirement to clear history or
wait for every counter to reach zero. Replay preserves the original identity and
frozen payload so the normal consumer can reconcile the provider. A blocked job,
lease expiry or successful requeue does **not** prove older remote requests have
finished, authorize CANCEL ahead of ambiguous OPEN, or justify rewriting motion
state. Diagnose unexpected dispatching state; never remove lease/history evidence.

### 3. Check delivery capability

For erasure:

```sh
dc exec -T core-backend printenv ERASURE_DELIVERY_ENABLED
```

The configured value must be true for runtime delivery. False/unset means this
release does not enable it by default. A true value alone does not prove that
credentials, worker execution and VMS connectivity are healthy. Use the approved
release/activation procedure and confirm actual progress in step 5.

**OPEN runtime delivery is not constructed/started by `index.ts` in this release.**
There is no OPEN enable switch here. Requeue can succeed and leave the job pending;
this command is not a way around the separate OPEN activation prerequisite.

### 4. Requeue with explicit fences

All six options are mandatory and may appear once:

| Option | Source |
| --- | --- |
| `--kind` | selected item's kind |
| `--id` | selected job ID |
| `--request-id` | new UUID for this decision; preserve it for uncertain replies |
| `--expected-status` | blocked, as freshly inspected |
| `--expected-attempt-count` | freshly inspected `attemptCount` |
| `--reason-code` | fixed reason describing the repair |

| Requeue reason | Meaning |
| --- | --- |
| `configuration_repaired` | a local setting/key problem was corrected |
| `provider_recovered` | the provider failure was repaired |

Set COUNT from inspection; 3 below is only an example. Generate a UUID with Node
inside the existing container, so no host `uuidgen` installation is required:

```sh
COUNT=3
REQ=$(dc exec -T core-backend node -e 'process.stdout.write(require("node:crypto").randomUUID())')
recovery requeue --kind "$KIND" --id "$JOB_ID" --request-id "$REQ" --expected-status blocked --expected-attempt-count "$COUNT" --reason-code provider_recovered
```

Keep REQ in the incident record. The response contains the same request UUID,
database `requeuedAt` and `alreadyApplied:false`. The expected values are
concurrency fences, not proof of a human inspection. A changed job is refused.

If the reply is lost or uncertain, run **the same full command with the same REQ**.
A matching committed request returns the original time and `alreadyApplied:true`,
even if a worker has since claimed/completed it. Do not generate a new UUID to
find out whether an uncertain operation committed.

### 5. Confirm delivery

```sh
recovery inspect --kind "$KIND" --id "$JOB_ID"
```

| Status | Next action |
| --- | --- |
| pending | Work is queued/retrying/in flight. Check lease/scheduling and actual worker operation; erasure interval defaults to 30 seconds, with retry backoff possible |
| delivered | Core recorded provider acceptance |
| blocked | Reassess the current sanitized failure; it may be a different problem. A new decision requires fresh inspection and a new request UUID |

Recovery success proves only that scheduling and audit committed, not that the
worker ran or VMS received the request. The tool enables no worker.

## Explicit replay of an erasure

Discover delivered or historical duplicate erasures with separate filtered reads:

```sh
recovery list --kind erasure --status delivered
recovery list --kind erasure --status duplicate
```

These status filters require kind erasure. Select and inspect the event as above;
use its actual delivered/duplicate status and attempt count. The action is then:

```sh
REQ=$(dc exec -T core-backend node -e 'process.stdout.write(require("node:crypto").randomUUID())')
recovery replay-erasure --kind erasure --id "$JOB_ID" --request-id "$REQ" --expected-status delivered --expected-attempt-count "$COUNT" --reason-code provider_restore
```

Use `provider_restore` for exact replay under an authorized restore-reconciliation
procedure; `legacy_erasure_repair` for an identified historical processing or
acknowledgement gap. They are audit reasons, not different replay algorithms.
Both send the original event ID/body through the normal worker and bypass no
provider conflict. A delivered OPEN is not replayable through this tool.

Current `DATA_RETENTION.md` permits synthetic data only; real-personal-data backup/
restore controls are not approved. A replay/audit entry does not release restore
quarantine or substitute for an authoritative erasure journal outside backups.

## Check for motions stuck after close

Residents see "Finalising results" until a motion reaches a final status. This check
is how the deployment operator finds a motion that does not get there (RFC D17,
#223). A motion's status is only the signal: it says that a motion is unfinished,
not why, and reading it authorizes no action. The operator finds the motion,
collects the evidence below, and hands it to the owner of the failing part: the Core
owner for Core's records and deliveries, the VMS owner for VMS and the chain. The
operator repairs only infrastructure: the anchor wallet's funds and the chain node.

With `CORE_VOTING_ENABLED=true`, Core's governance routine schedules OPEN,
close and SEAL work. Inspect Core and VMS evidence for the same motion. The
recovery CLI does not list or requeue SEAL jobs. Give blocked SEAL delivery
or finalization to the Core owner for investigation.

**When:** before every demo, and once a day while a server runs.

**Stuck means:** status `PUBLISHED`, `OPEN` or `SEAL_IN_PROGRESS` more than 15
minutes after `closes_at`, or status `SEAL_FAILED` at any time. A healthy close
takes seconds. No code sets `SEAL_FAILED` today; the query lists it so that zero
rows never hide a failed close.

```sh
dc exec -T core-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT id, status, closes_at, now() - closes_at AS overdue
FROM motions
WHERE (status IN ('PUBLISHED', 'OPEN', 'SEAL_IN_PROGRESS')
       AND closes_at < now() - interval '15 minutes')
   OR status = 'SEAL_FAILED'
ORDER BY closes_at;
SQL
```

`(0 rows)` means no motion is overdue. It does not prove that every earlier close
finished well. For each row:

| Status | What it shows | Action |
| --- | --- | --- |
| `PUBLISHED` | Core has accepted no votable OPEN. It does not prove that VMS never opened: Core keeps a late VMS receipt without promoting the motion (#210) | Hand to the Core owner with the motion id. Do not cancel on status alone: cancelling needs inspected evidence that OPEN was never dispatched, or VMS's answer to CANCEL. Use the audited `cancel-motion` procedure above |
| `OPEN` | Core has not recorded the closing request | Check that `core-backend` runs and read `dc logs --tail 100 core-backend`; hand to the Core owner |
| `SEAL_IN_PROGRESS` | Core decided to close. It does not prove that SEAL was sent, is retrying, or will finish | Read VMS's answers to SEAL for this motion (below) and act only on a confirmed answer; otherwise hand to the Core owner |
| `SEAL_FAILED` | Finalization failed | Hand to the Core and VMS owners; nothing to retry |

**Retryable RPC reads.** An RPC read can fail through a connection error, a
timeout, an HTTP error or a JSON-RPC error returned by the node. VMS returns
`503 chain_unavailable` when the SEAL roster-anchor read fails, or when an
anchor read fails before or after the write during OPEN or SEAL. It also
returns `503 chain_unavailable` when a finality read fails. VMS skips finality
checks only on Anvil (chain ID `31337`). If the 15-second finality wait expires,
VMS returns 503 with `anchoring did not complete`. Core schedules these
responses for retry when voting is enabled. The write may already be on-chain.
Let the normal retry check the existing commitment before taking any operator
action. HTTP 500 still sends the delivery to operator handling.

**VMS's answers to SEAL.** VMS logs under Core's motion id. Read a whole day
because health checks can push the relevant lines out of the log tail.

```sh
dc logs -t --since 24h vms | grep <motion id>
```

Every SEAL leaves an access line `POST /motions/<motion id>/seal ... <status>`. Some
causes also write an app line naming the motion. Chain-read diagnostics end
with a category such as `timeout`, `connection_error`, `http_error` or `rpc_error`.
Use the motion ID and category when correlating those records.

| VMS log | Cause | Who acts | Action |
| --- | --- | --- | --- |
| 503 with `anchor wallet has insufficient funds, motion <id> is in 'sealing'` | The anchor wallet cannot pay | Operator | Fund the anchor wallet; its address is the contract's `writer()`. The next retry sends again, without a restart |
| 503 with `anchoring did not complete, motion <id> is in 'sealing'` | The write, or the 30 s receipt wait, failed | Operator | Check the node at `BLOCKCHAIN_RPC_URL`. If the write still reaches the chain, the next retry finds and adopts it |
| 503 with `anchor of motion <id> not final after 15 s` | The finality wait expired | Core worker | Let the normal retry check the existing anchor and wait for finality again |
| 503 with `chain unavailable during anchoring, motion <id> is in 'sealing': <category>` | A chain read before or after the write failed, including a JSON-RPC error on the finality read. The write may already be on-chain | Operator | Check the node at `BLOCKCHAIN_RPC_URL`. The normal retry can adopt an existing anchor |
| 503 with `roster anchor read failed for motion <id>: <category>` | The SEAL roster-anchor read failed or timed out before SEAL proceeded | Operator | Check the node and let Core retry |
| 503 with no app line | SEAL timed out waiting for the motion lock | Core worker | Let the normal retry acquire the lock after the holder finishes |
| 409 | `motion is not open`: Core and VMS disagree on the motion's state. Any other 409 is an integrity conflict | Core owner (`motion is not open`); Core and VMS owners (any other 409) | Stop. Reconciliation or an integrity check, never a retry |
| 500 | Any cause, for example the anchor transaction reverted, roster or ballot weights disagree, or a proof row conflict. Some causes write an app line | VMS and Core owners | Stop. Core will record every 500 as `http_500`, so do not read a cause from Core |

For the 503 responses above, let Core schedule the retry. If a retryable
error persists, share the motion ID, HTTP status and fixed error code with the
service owner. Keep endpoint URLs, credentials and raw provider errors out of
incident notes. A VMS restart does not resolve these errors. Startup verifies
the chain and fails while the node is unreachable, which can take ballots and
reads offline. VMS refuses CANCEL on a `sealing` motion with 409.

Never cancel, re-seal or change a motion's status by hand: being stuck grants no
extra power, and every change goes through the audited, fenced commands of this
runbook.

## Refusals and failures

Success is one JSON line on stdout with exit 0. Invalid arguments exit 2; other
refusals/failures exit 1 with one fixed-code JSON line on stderr. Inputs, execution
identity and raw exceptions are never echoed.

| Error | Action |
| --- | --- |
| invalid_arguments | Compare flags with help. Missing, duplicate, unknown, cross-action or unsupported combinations are refused before DB connection |
| not_found | Check kind, then job ID |
| unsupported_job | SEAL/CANCEL are not recoverable here |
| state_changed | Inspect again and reassess the decision with fresh expected values |
| lease_present | Stored lease metadata exists. Let active work complete; diagnose unexpected terminal metadata without clearing it manually |
| request_conflict | Establish what that UUID already names; it may differ in request values or execution UID/GID. Do not replace an uncertain decision with a fresh UUID blindly |
| recovery_failed | Check DB/service health and bounded-lock contention. A mutation may have committed, including before disconnect failed: retry the same full request/UUID to learn the result |

Pending jobs, including expired leases, remain under normal fenced retry logic.
The recovery tool refuses them, delivered OPENs and SEAL/CANCEL.

## Audit and implementation limits

Applied requeue/replay and one `delivery_recovery_requests` row commit atomically.
The row stores request/job IDs, action, fixed reason, expected prior status/count,
database time and effective Unix UID/GID. Listing, inspection and refusals add no
row. Request advisory lock precedes job row lock; state/lease checks are sampled
after bounded locks. Recovery takes no motion lock and performs no HTTP/chain I/O.

UID/GID are execution context, not human attribution. Normal container exec uses
the image user, so operators normally record the same numbers. Names/hostnames are
not copied. UPDATE/DELETE triggers protect ordinary writes, not a database owner
who can TRUNCATE or remove protections; current Compose uses that elevated account.
Restricted Core runtime credentials remain a separate infrastructure follow-up.

The audit lives in Core's disposable database, not an external restore journal.
Original IDs, event bodies, frozen data, receipts and attempt history are retained.
No job outcome establishes remote quiescence or relaxes cancellation ordering.
Real-data retention/access/restore policy still requires shared agreement.

Review/design references: #165 accepted access/audit contract; #151 deployment
erasure acceptance; #155 OPEN activation; #161 user signer; #156 live erasure
harness. If #177 lands first, reconcile the additive schema inventory and test
cleanup with its journal/deletion guards; recovery itself changes no motion status.
