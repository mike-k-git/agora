# Core outbox operator recovery (#165)

Core owner accepted this local CLI/access-audit contract on
[#165](https://github.com/mike-k-git/agora/issues/165), under #132. It adds
inspect/requeue operability for the existing fenced consumers. It schedules
existing work and leaves provider delivery to the normal workers.

## Access boundary and audit

Only deployment operators with permitted access to the execution environment
and Core database credentials may run this tool. Control shell/container exec
access and secret access through deployment/host permissions. The CLI is not an
HTTP endpoint and does not accept resident tokens, organization-admin authority,
an operator name, or caller-supplied UID/GID. It introduces no platform-operator
login mechanism. A database credential alone is not proof of a human identity;
the deployment permission boundary is responsible for authorized execution.

Successful mutations record effective OS UID/GID as **execution context**, not
proof of the human at the terminal. UID/GID are local to that execution environment.
The tool reads them directly from the Unix process and never prints them.
Neither account names nor hostnames are copied into the audit.

`delivery_recovery_requests` contains the request UUID, opaque job reference,
action, fixed reason code, execution UID/GID, expected prior status/attempt count
and database-clock timestamp. Its update/delete trigger makes it append-only
under ordinary writes; a database owner who changes triggers is outside that
boundary. Failed validation/refused requests and inspection do not append rows.
An applied audit entry and the requeue commit in one bounded transaction.

The audit stays in the Core database. It is not an external restore journal,
and does not prove provider quiescence or authorize release from restore
quarantine. Existing `DATA_RETENTION.md` synthetic-only/pre-MVP controls remain
in force. Audit data follows the disposable Core database lifecycle; production
personal-data retention/access rules still require the shared policy decision.

## Build and inspect

Supply `DATABASE_URL` (or `CORE_DATABASE_URL`) through the permitted deployment
secret mechanism. The tool does not load environment files or need signing keys.
Never paste connection strings into shared logs. Apply the Core migration before
using recovery.

Development:

```sh
pnpm exec tsx src/commands/outbox-recovery.ts --help
pnpm exec tsx src/commands/outbox-recovery.ts inspect --kind open --id <command-uuid>
pnpm exec tsx src/commands/outbox-recovery.ts inspect --kind erasure --id <event-uuid>
```

Built tooling (`pnpm build` first):

```sh
pnpm recovery --help
```

The production image can run `node dist/commands/outbox-recovery.js` directly.
Inspection returns status, attempt count, sanitized error code, lease presence/
expiry/active state, scheduling time, receipt-presence indicator and counts of
dispatching, unresolved and legacy attempts. It returns no lease token, subject
identifier, payload, roster, ballot, account identity or raw exception. Counts
and state come from one database snapshot; lease activity uses the database clock.
An unrecognized legacy error string is omitted rather than printed.

## Explicit recovery actions

First repair the configuration/provider problem according to its operational
runbook. Use the inspection result as the expected status/attempt-count fence.
Reason codes are fixed identifiers, not free text or a place for personal data.

```sh
pnpm recovery requeue --kind open --id <command-uuid> \
  --request-id <new-request-uuid> --expected-status blocked \
  --expected-attempt-count <inspected-count> --reason-code provider_recovered

pnpm recovery requeue --kind erasure --id <event-uuid> \
  --request-id <new-request-uuid> --expected-status blocked \
  --expected-attempt-count <inspected-count> --reason-code configuration_repaired

pnpm recovery replay-erasure --kind erasure --id <original-event-uuid> \
  --request-id <new-request-uuid> --expected-status delivered \
  --expected-attempt-count <inspected-count> --reason-code provider_restore
```

`requeue` permits BLOCKED OPEN and BLOCKED erasure jobs, with
`configuration_repaired` or `provider_recovered`. `replay-erasure` permits
DELIVERED or historical DUPLICATE erasure jobs, with `provider_restore` or
`legacy_erasure_repair`. Replaying uses the exact original event ID/body.
Pending jobs (including expired leases), delivered OPENs, SEAL/CANCEL and
unsupported state/action combinations are refused. Expired pending jobs remain
the responsibility of existing fenced claim/retry logic.

All mutations require a request UUID. If a reply is lost, retry **the same full
request**, including expected values and reason, with the same request UUID.
A matching committed request returns its original timestamp and
`alreadyApplied: true`, even if a worker has since claimed/completed that job.
It does not requeue again. Conflicting reuse fails. A genuinely new recovery
decision needs fresh inspection and a new request UUID.

The request advisory lock precedes the job row lock. State/generation and lease
checks run after acquiring the row; waits use existing Core server timeouts.
Recovery takes no domain row lock, performs no HTTP/chain I/O and changes no
motion state. Original request identity, frozen data, provider receipt and
attempt history remain intact. Older unresolved/legacy attempts remain relevant;
a blocked job or audit entry does not establish remote quiescence. Existing
completion fencing and durable cancel-intent checks continue to apply.

## Results and deployment gates

One JSON result is written to stdout on success. Invalid arguments exit 2;
refused or failed operations exit 1 with a fixed error code on stderr. Raw
exceptions and supplied invalid values are never printed. Cleanup failure also
uses a generic error; a committed mutation may therefore require retrying its
same request ID to confirm the result. The tool does not enable workers, grant
cancel permission or claim that a queued request has reached VMS.

#151/#152 running-provider/profile evidence and live acceptance remain required
for erasure activation. #155 remains the OPEN runtime prerequisite. #161 remains
the separate user-signer registration gate. Reuse the #156 harness for configured
live erasure/exact-replay/delayed-OPEN verification. No shared configuration,
provider wire behavior or frontend/BFF contract is changed by this tool.
