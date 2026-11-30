# Pre-MVP Data Retention Policy

This policy applies until the team approves and implements a production data
retention and restore policy. It is a deployment gate, not a claim that the
current development stack is suitable for real personal data.

## Deployment Gate

- Agora environments may use synthetic development and test data only.
- No deployment may process real personal data while the temporary controls
  in this document are the active policy.
- Enabling production personal-data processing requires the replacement
  controls listed below to be approved, implemented, and verified first.
- This gate is administrative. The current Compose files do not isolate
  development and production volumes or enforce these restrictions, and
  `make prod` is not an approved real-personal-data deployment path.

## Required Live Erasure

- RFC D11's Core erasure operation is implemented through the HTTP endpoint,
  active-account barrier, migration, durable outbox delivery, and Core
  contract tests. Real-data deployment requires joint verification of VMS
  delivery, the capability lifetime bound, and production retention and
  restore controls.
- In one live database transaction, Core clears the person's email, name fields,
  password hash, OAuth identifiers and TOTP secret. It deletes refresh sessions,
  current organization-admin assignments, invitations claimed by the account,
  and organization requests submitted by the account.
- Core ends open memberships and clears notification read timestamps across
  all memberships of the account, including ended ones. It retains the
  notification rows and other recipients' read timestamps. Unclaimed
  invitations remain, including ones addressed to the same email. Core does
  not search arbitrary free text. See the [Core erasure
  transaction](core/backend/src/modules/auth/repository.ts) and its
  [database contract tests](core/backend/tests/database/account-erasure-contract.test.ts).
- The transaction also queues an immutable VMS erasure event. Core returns
  success after this transaction commits, independently of VMS delivery.
- The pseudonymous account row and documented historical governance
  relationships remain and may still be personal data when combined with
  organization or unit records.
- VMS must retain an erased-subject tombstone so delayed commands cannot
  recreate the identity link. Core delivers the erasure to VMS only when
  `ERASURE_DELIVERY_ENABLED=true`; the default is `false`
  (`docker-compose.base.yml`). It clears copied roster identity but preserves
  frozen unit eligibility, ballot data, proofs, and decisions. Capability JWTs
  are not revoked; authorization converges when VMS applies the tombstone, and
  the enforced 330-second maximum acceptance window bounds pre-convergence use.
- Under this temporary policy, delivered Core erasure events and VMS tombstones
  are retained indefinitely and remain replayable because command and restore
  horizons are not yet bounded. They contain pseudonymous subject identifiers
  and are used only to prevent identity resurrection.

## Logs and Elasticsearch

- Logs must never contain passwords, raw access or refresh credentials, token
  hashes, signing keys, connection strings, email addresses, or account names.
- Opaque request IDs and refresh-family IDs may be used only for local security
  diagnostics. They must not be enriched with account identity or shipped to a
  persistent production log store under this policy.
- Account-erasure outbox payloads, subject UUIDs, and VMS tombstones must not be
  emitted to application logs. Delivery logs use only event IDs and sanitized
  status or error codes. Monitoring separates retryable pending events,
  terminal duplicates, and blocked conflicts so one subject never parks the
  queue for another.
- Application-log ingestion into Logstash or Elasticsearch is prohibited for
  environments containing real personal data.
- The Elasticsearch volume and `agora-logs-*` indices are for synthetic data
  only. Their approved retention is 7 days (30/11): the lifecycle policy
  `agora-logs` deletes an index 7 days after it is created
  (`infra/elk/elasticsearch/policies/ilm-agora-logs.json`). The snapshot policy
  `agora-logs-daily` takes a snapshot at 03:01 each day and expires it after 6
  days (`slm-agora-logs.json`), so a log line can remain in a snapshot until
  about day 14. They must not be reused for real personal data.

## Mail and Mailpit

- The bundled Mailpit inbox is for synthetic messages only, including account
  export and erasure confirmations. SMTP is internal to the stack and the
  inbox UI is published on loopback.
- Mailpit prunes the oldest messages above 200 once a minute, so the inbox can
  temporarily exceed 200 messages. No age limit or persistent mailbox volume
  is configured. Treat the inbox as disposable and clear it at the end of a
  test run, or remove the disposable Mailpit container.
- Account erasure removes data from Core according to the policy above. It
  does not purge messages already accepted by Mailpit or another SMTP service.
  Export confirmation includes neither the export file nor a download link.

## Backups and PostgreSQL WAL

- Database backups, host or cloud volume snapshots, Elasticsearch snapshots,
  replication slots, WAL archiving, and point-in-time recovery are prohibited
  for environments containing real personal data under this policy.
- PostgreSQL's normal local WAL remains part of its disposable database volume;
  it is not copied into a separate archive and follows that volume's lifecycle.
- Development data and volumes are disposable and must not be promoted into a
  production environment.

## Requirements Before Real Personal Data

The replacement policy must define and enforce:

- maximum retention periods for application, proxy, container, database, and
  Elasticsearch logs;
- retention, access, and deletion controls for SMTP and stored mail, including
  any external provider;
- redaction rules, access control, deletion monitoring, and Elasticsearch
  lifecycle management;
- encrypted backup cadence, access control, expiry, and restore testing;
- WAL and point-in-time-recovery retention, including replication-slot limits;
- isolated production project names, volumes, secrets, and authenticated
  Elasticsearch access so development data cannot be promoted accidentally;
- monitoring and alerting for pending Core-to-VMS erasure delivery and the
  enforced 300-second capability lifetime and 330-second effective acceptance
  window;
- server-side lock and statement timeouts below every client-side query timeout,
  with rollback and retry behavior tested under lifecycle-lock contention;
- a restore quarantine in which all account erasures newer than the restored
  state are reapplied before the system can serve traffic;
- an authoritative erasure journal outside the Core/VMS backup rollback domain,
  with stable event IDs, and VMS tombstones used for replay;
- bounded delayed-command and restore horizons before any erasure journal or
  tombstone retention can be shortened;
- matching Privacy Policy and Terms of Service disclosures.

The Core, VMS, and infrastructure maintainers jointly own replacement of this
policy. Any change must be reviewed as an architecture decision and reflected
in the RFC before a real-data deployment is approved.
