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

## Required Live Core Erasure

- RFC D11 defines a Core erasure operation that is not implemented yet. Its
  backend, active-account barrier, migration, and contract tests must land
  before the real-data deployment gate can be replaced.
- Once implemented, Core erasure removes the documented personal and sign-in
  fields from the account row, credentials, refresh sessions, and current admin
  assignments immediately from the live database transaction and closes active
  memberships. It does not search unlinked invites or arbitrary free text.
- The pseudonymous account row and documented historical governance
  relationships remain and may still be personal data when combined with
  organization or unit records.
- VMS identity and capability retention is separate work and must not be
  represented as completed by Core erasure.

## Logs and Elasticsearch

- Logs must never contain passwords, raw access or refresh credentials, token
  hashes, signing keys, connection strings, email addresses, or account names.
- Opaque request IDs and refresh-family IDs may be used only for local security
  diagnostics. They must not be enriched with account identity or shipped to a
  persistent production log store under this policy.
- Application-log ingestion into Logstash or Elasticsearch is prohibited for
  environments containing real personal data.
- The existing Elasticsearch volume and `agora-logs-*` indices are for
  synthetic development data only. They have no approved production retention
  period and must not be reused for production data.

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
- redaction rules, access control, deletion monitoring, and Elasticsearch
  lifecycle management;
- encrypted backup cadence, access control, expiry, and restore testing;
- WAL and point-in-time-recovery retention, including replication-slot limits;
- isolated production project names, volumes, secrets, and authenticated
  Elasticsearch access so development data cannot be promoted accidentally;
- a restore quarantine in which all account erasures newer than the restored
  state are reapplied before the system can serve traffic;
- the durable erasure record or equivalent mechanism used for that replay;
- matching Privacy Policy and Terms of Service disclosures.

The Core and infrastructure maintainers jointly own replacement of this policy.
Any change must be reviewed as an architecture decision and reflected in the
RFC before a real-data deployment is approved.
