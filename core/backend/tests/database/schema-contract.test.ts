import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { Pool } from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const pool = new Pool({ connectionString: databaseUrl });

// One exact expectation for the current migrated schema; no opt-in profile.

function isDatabaseError(
  error: unknown,
  expected: { code: string; column?: string; constraint?: string },
): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const databaseError = error as {
    code?: string;
    column?: string;
    constraint?: string;
  };

  return (
    databaseError.code === expected.code &&
    (expected.column === undefined ||
      databaseError.column === expected.column) &&
    (expected.constraint === undefined ||
      databaseError.constraint === expected.constraint)
  );
}

after(async () => {
  await pool.end();
});

const expectedColumnSpecs: Record<string, string> = {
  account_erasure_deliveries:
    "event_id:uuid status:account_erasure_delivery_status " +
    "next_attempt_at:timestamptz attempt_count:int4 last_error_code:varchar " +
    "lease_token:uuid lease_expires_at:timestamptz",
  account_erasure_events:
    "id:uuid type:varchar schema_version:int4 subject_id:uuid erased_at:timestamptz",
  attachments:
    "id:uuid filename:varchar mime_type:varchar storage_key:varchar " +
    "created_at:timestamptz",
  clauses:
    "id:uuid organization_id:uuid clause_number:varchar title:varchar " +
    "content:text version:int4 parent_clause_id:uuid status:clause_status " +
    "valid_from:timestamptz valid_to:timestamptz created_by_motion_id:uuid " +
    "created_at:timestamptz updated_at:timestamptz",
  delivery_attempts:
    "id:uuid motion_command_id:uuid erasure_event_id:uuid state:delivery_attempt_state " +
    "created_at:timestamptz initial_lease_expires_at:timestamptz dispatch_started_at:timestamptz " +
    "observed_at:timestamptz outcome:varchar error_code:varchar legacy:bool",
  delivery_recovery_requests:
    "id:uuid motion_command_id:uuid erasure_event_id:uuid action:varchar reason_code:varchar " +
    "actor_uid:int4 actor_gid:int4 previous_status:varchar previous_attempt_count:int4 created_at:timestamptz",
  invites:
    "id:uuid email:varchar organization_id:uuid unit_id:uuid " +
    "role:membership_type token_hash:varchar status:invite_status " +
    "expires_at:timestamptz claimed_by_user_id:uuid claimed_at:timestamptz " +
    "revoked_at:timestamptz created_at:timestamptz updated_at:timestamptz",
  memberships:
    "id:uuid user_id:uuid organization_id:uuid unit_id:uuid " +
    "type:membership_type valid_from:timestamptz valid_to:timestamptz " +
    "created_at:timestamptz updated_at:timestamptz",
  motion_commands:
    "id:uuid motion_id:uuid type:motion_command_type " +
    "status:motion_command_status next_attempt_at:timestamptz attempt_count:int4 " +
    "last_error_code:varchar created_at:timestamptz completed_at:timestamptz " +
    "lease_token:uuid lease_expires_at:timestamptz provider_tx_hash:varchar first_confirmed_at:timestamptz first_confirmation_timely:bool",
  motion_cancellation_requests:
    "id:uuid motion_id:uuid expected_fence:varchar reason_code:varchar actor_uid:int4 actor_gid:int4 route:varchar created_at:timestamptz",
  motion_decision_aggregates:
    "motion_id:uuid seal_command_id:uuid outcome:varchar tally_yes:text tally_no:text quorum_met:bool " +
    "sealed_root:varchar anchored_tx:varchar sealed_at:text decision_digest:varchar signature:varchar preimage_version:int2 " +
    "roster_root:varchar passing_threshold:varchar quorum_basis:quorum_basis quorum_threshold:varchar leaf_count:int8 " +
    "chain_id:int4 contract_address:varchar writer_address:varchar block_tag:varchar block_number:varchar block_hash:varchar " +
    "block_timestamp:varchar verified_at:timestamptz",
  motion_roster_authorizations: "id:uuid roster_unit_id:uuid user_id:uuid",
  motion_roster_snapshots:
    "motion_id:uuid organization_id:uuid passing_threshold:numeric " +
    "quorum_basis:quorum_basis quorum_threshold:numeric frozen_at:timestamptz",
  motion_roster_units: "id:uuid motion_id:uuid unit_id:uuid weight:numeric",
  motion_status_transitions:
    "id:int8 motion_id:uuid previous_status:motion_status new_status:motion_status " +
    "actor_user_id:uuid changed_at:timestamptz",
  motions:
    "id:uuid organization_id:uuid title:varchar description:text " +
    "status:motion_status vote_type:vote_type quorum_threshold:numeric " +
    "passing_threshold:numeric opens_at:timestamptz closes_at:timestamptz " +
    "created_by_user_id:uuid clause_id:uuid proposed_clause:text " +
    "attachment_id:uuid cancel_reason:text cancelled_at:timestamptz " +
    "cancelled_by_user_id:uuid created_at:timestamptz updated_at:timestamptz",
  notifications:
    "id:uuid recipient_membership_id:uuid type:varchar title:varchar " +
    "message:text payload:jsonb read_at:timestamptz created_at:timestamptz",
  organization_admins:
    "id:uuid user_id:uuid organization_id:uuid created_at:timestamptz",
  organization_requests:
    "id:uuid requester_user_id:uuid organization_name:varchar address:varchar " +
    "status:organization_request_status reviewed_by_user_id:uuid " +
    "reviewed_at:timestamptz rejection_reason:text created_at:timestamptz " +
    "updated_at:timestamptz",
  organizations:
    "id:uuid name:varchar address:varchar created_at:timestamptz " +
    "updated_at:timestamptz",
  proposal_reactions:
    "id:uuid proposal_id:uuid membership_id:uuid reaction:bool " +
    "created_at:timestamptz updated_at:timestamptz",
  proposals:
    "id:uuid organization_id:uuid submitted_by_membership_id:uuid " +
    "title:varchar description:text status:proposal_status " +
    "archive_reason:text archived_by_user_id:uuid created_at:timestamptz " +
    "updated_at:timestamptz",
  refresh_tokens:
    "id:uuid user_id:uuid family_id:uuid token_hash:varchar " +
    "expires_at:timestamptz revoked_at:timestamptz created_at:timestamptz",
  super_user: "id:uuid",
  units:
    "id:uuid organization_id:uuid name:varchar number:varchar " +
    "created_at:timestamptz updated_at:timestamptz",
  users:
    "id:uuid email:varchar first_name:varchar last_name:varchar " +
    "password_hash:varchar oauth_provider:varchar oauth_subject:varchar " +
    "totp_secret:varchar anonymized_at:timestamptz created_at:timestamptz " +
    "updated_at:timestamptz",
};

const expectedColumns = Object.entries(expectedColumnSpecs)
  .flatMap(([table, columns]) =>
    columns.split(" ").map((column) => `${table}.${column}`),
  )
  .concat([
    "motion_status_transitions.publication_format:int2",
    "motion_status_transitions.publication_fence:uuid",
    "notifications.publication_transition_id:int8",
    "notifications.publication_motion_id:uuid",
  ])
  .sort();

const expectedPrimaryKeys: Record<string, string> = Object.fromEntries(
  Object.keys(expectedColumnSpecs).map((table) => [table, "id"]),
);
expectedPrimaryKeys.account_erasure_deliveries = "event_id";
expectedPrimaryKeys.motion_roster_snapshots = "motion_id";
expectedPrimaryKeys.motion_decision_aggregates = "motion_id";

const requiredColumns = new Set([
  ...expectedColumnSpecs.motion_decision_aggregates!.split(" ").map((column) => `motion_decision_aggregates.${column.split(":")[0]}`),
  ...Object.entries(expectedPrimaryKeys).map(
    ([table, column]) => `${table}.${column}`,
  ),
  "refresh_tokens.user_id",
  "refresh_tokens.family_id",
  "refresh_tokens.token_hash",
  "refresh_tokens.expires_at",
  "refresh_tokens.created_at",
  "account_erasure_deliveries.status",
  "account_erasure_events.type",
  "account_erasure_events.schema_version",
  "account_erasure_events.subject_id",
  "account_erasure_events.erased_at",
  "delivery_attempts.state",
  "delivery_attempts.created_at",
  "delivery_attempts.legacy",
  "delivery_recovery_requests.action",
  "delivery_recovery_requests.reason_code",
  "delivery_recovery_requests.actor_uid",
  "delivery_recovery_requests.actor_gid",
  "delivery_recovery_requests.previous_status",
  "delivery_recovery_requests.previous_attempt_count",
  "delivery_recovery_requests.created_at",
  "invites.email",
  "invites.organization_id",
  "invites.unit_id",
  "invites.token_hash",
  "invites.expires_at",
  "invites.role",
  "invites.status",
  "memberships.type",
  "motion_commands.motion_id",
  "motion_commands.type",
  "motion_commands.status",
  "motion_commands.next_attempt_at",
  "motion_commands.attempt_count",
  "motion_commands.created_at",
  "motion_cancellation_requests.motion_id",
  "motion_cancellation_requests.expected_fence",
  "motion_cancellation_requests.reason_code",
  "motion_cancellation_requests.actor_uid",
  "motion_cancellation_requests.actor_gid",
  "motion_cancellation_requests.route",
  "motion_cancellation_requests.created_at",
  "motion_roster_authorizations.roster_unit_id",
  "motion_roster_authorizations.user_id",
  "motion_roster_snapshots.organization_id",
  "motion_roster_snapshots.passing_threshold",
  "motion_roster_snapshots.quorum_basis",
  "motion_roster_snapshots.quorum_threshold",
  "motion_roster_snapshots.frozen_at",
  "motion_roster_units.motion_id",
  "motion_roster_units.unit_id",
  "motion_roster_units.weight",
  "motion_status_transitions.motion_id",
  "motion_status_transitions.changed_at",
  "organization_requests.requester_user_id",
  "organization_requests.organization_name",
  "organization_requests.status",
  "account_erasure_deliveries.next_attempt_at",
  "account_erasure_deliveries.attempt_count",
]);

const expectedColumnDefaults: Record<string, string> = {
  "account_erasure_deliveries.next_attempt_at": "CURRENT_TIMESTAMP",
  "account_erasure_deliveries.attempt_count": "0",
  "delivery_attempts.state": "'claimed'::delivery_attempt_state",
  "delivery_attempts.created_at": "CURRENT_TIMESTAMP",
  "delivery_attempts.legacy": "false",
  "delivery_recovery_requests.created_at": "clock_timestamp()",
  "invites.status": "'PENDING'::invite_status",
  "motion_commands.status": "'pending'::motion_command_status",
  "motion_commands.next_attempt_at": "CURRENT_TIMESTAMP",
  "motion_commands.attempt_count": "0",
  "motion_cancellation_requests.created_at": "clock_timestamp()",
  "motion_status_transitions.id": "nextval('motion_status_transitions_id_seq'::regclass)",
  "organization_requests.status": "'PENDING'::organization_request_status",
};

test("migrated schema matches exact tables, columns, keys, types, defaults and nullability", async () => {
  const columns = await pool.query<{
    characterMaximumLength: number | null;
    columnDefault: string | null;
    columnName: string;
    datetimePrecision: number | null;
    isNullable: "NO" | "YES";
    numericPrecision: number | null;
    numericScale: number | null;
    tableName: string;
    typeName: string;
  }>(
    `SELECT columns.table_name AS "tableName",
            columns.column_name AS "columnName",
            columns.udt_name AS "typeName",
            columns.is_nullable AS "isNullable",
            columns.column_default AS "columnDefault",
            columns.character_maximum_length AS "characterMaximumLength",
            columns.datetime_precision AS "datetimePrecision",
            columns.numeric_precision AS "numericPrecision",
            columns.numeric_scale AS "numericScale"
       FROM information_schema.columns
       JOIN information_schema.tables
         ON tables.table_schema = columns.table_schema
        AND tables.table_name = columns.table_name
      WHERE columns.table_schema = 'public'
        AND tables.table_type = 'BASE TABLE'
        AND columns.table_name <> '_prisma_migrations'`,
  );

  assert.deepEqual(
    columns.rows
      .map((row) => `${row.tableName}.${row.columnName}:${row.typeName}`)
      .sort(),
    expectedColumns,
  );

  for (const column of columns.rows) {
    const columnKey = `${column.tableName}.${column.columnName}`;

    assert.equal(
      column.columnDefault,
      expectedColumnDefaults[columnKey] ?? null,
      `unexpected default for ${columnKey}`,
    );
    assert.equal(
      column.isNullable,
      requiredColumns.has(columnKey) ? "NO" : "YES",
      `unexpected nullability for ${columnKey}`,
    );

    if (column.typeName === "varchar") {
      const recoveryLengths: Record<string, number> = {
        "delivery_recovery_requests.action": 32,
        "delivery_recovery_requests.reason_code": 64,
        "delivery_recovery_requests.previous_status": 16,
        "motion_cancellation_requests.expected_fence": 64,
        "motion_cancellation_requests.reason_code": 64,
        "motion_cancellation_requests.route": 16,
        "motion_decision_aggregates.outcome": 16,
        "motion_decision_aggregates.sealed_root": 64,
        "motion_decision_aggregates.anchored_tx": 64,
        "motion_decision_aggregates.decision_digest": 64,
        "motion_decision_aggregates.signature": 130,
        "motion_decision_aggregates.roster_root": 64,
        "motion_decision_aggregates.passing_threshold": 6,
        "motion_decision_aggregates.quorum_threshold": 6,
        "motion_decision_aggregates.contract_address": 42,
        "motion_decision_aggregates.writer_address": 42,
        "motion_decision_aggregates.block_tag": 9,
        "motion_decision_aggregates.block_number": 66,
        "motion_decision_aggregates.block_hash": 66,
        "motion_decision_aggregates.block_timestamp": 66,
      };
      assert.equal(column.characterMaximumLength, recoveryLengths[columnKey] ?? 255);
    }
    if (column.typeName === "timestamptz") {
      assert.equal(
        column.datetimePrecision,
        columnKey === "account_erasure_events.erased_at" ? 3 : 6,
      );
    }
    if (column.typeName === "numeric") {
      const fixedPrecision =
        columnKey === "motion_roster_units.weight"
          ? { precision: 10, scale: 4 }
          : columnKey === "motion_roster_snapshots.passing_threshold" ||
              columnKey === "motion_roster_snapshots.quorum_threshold"
            ? { precision: 5, scale: 4 }
            : { precision: null, scale: null };
      assert.equal(column.numericPrecision, fixedPrecision.precision);
      assert.equal(column.numericScale, fixedPrecision.scale);
    }
  }

  const primaryKeys = await pool.query<{
    columnName: string;
    tableName: string;
  }>(
    `SELECT key_column_usage.table_name AS "tableName",
            key_column_usage.column_name AS "columnName"
       FROM information_schema.table_constraints
       JOIN information_schema.key_column_usage
         ON key_column_usage.constraint_schema =
            table_constraints.constraint_schema
        AND key_column_usage.constraint_name =
            table_constraints.constraint_name
      WHERE table_constraints.constraint_schema = 'public'
        AND table_constraints.constraint_type = 'PRIMARY KEY'
        AND table_constraints.table_name <> '_prisma_migrations'
      ORDER BY key_column_usage.table_name`,
  );

  assert.deepEqual(
    primaryKeys.rows.map((row) => `${row.tableName}.${row.columnName}`),
    Object.entries(expectedPrimaryKeys)
      .sort()
      .map(([table, column]) => `${table}.${column}`),
  );
});

test("migration defines the required enum values", async () => {
  const result = await pool.query<{ name: string; value: string }>(
    `SELECT pg_type.typname AS name, pg_enum.enumlabel AS value
       FROM pg_enum
       JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
      WHERE pg_type.typname = ANY($1::text[])
      ORDER BY pg_type.typname, pg_enum.enumsortorder`,
    [
      [
        "account_erasure_delivery_status",
        "clause_status",
        "delivery_attempt_state",
        "invite_status",
        "membership_type",
        "motion_command_status",
        "motion_command_type",
        "motion_status",
        "organization_request_status",
        "proposal_status",
        "quorum_basis",
        "vote_type",
      ],
    ],
  );
  const actualEnums: Record<string, string[]> = {};

  for (const row of result.rows) {
    (actualEnums[row.name] ??= []).push(row.value);
  }

  assert.deepEqual(actualEnums, {
    account_erasure_delivery_status: [
      "pending",
      "delivered",
      "duplicate",
      "blocked",
    ],
    clause_status: ["ACTIVE", "SUPERSEDED", "REPEALED"],
    delivery_attempt_state: ["claimed", "dispatching", "unresolved", "responded"],
    invite_status: ["PENDING", "CLAIMED", "REVOKED"],
    membership_type: ["OWNER", "TENANT"],
    motion_command_status: ["pending", "delivered", "blocked"],
    motion_command_type: ["open", "seal", "cancel"],
    motion_status: [
      "DRAFT",
      "IN_PROGRESS",
      "PUBLISHED",
      "OPEN",
      "SEAL_IN_PROGRESS",
      "CLOSED_YES",
      "CLOSED_NO",
      "CANCELLED_NO_QUORUM",
      "CANCELLED_BY_ADMIN",
      "SEAL_FAILED",
    ],
    proposal_status: ["DRAFT", "OPEN", "CLOSED", "ARCHIVED"],
    quorum_basis: ["headcount"],
    organization_request_status: ["PENDING", "APPROVED", "REJECTED"],
    vote_type: ["TENANT_VOTING", "OWNER_VOTING"],
  });
});

test("migrated schema defines exact foreign-key relationships", async () => {
  const result = await pool.query<{
    definition: string;
    name: string;
  }>(
    `SELECT pg_constraint.conname AS name,
            pg_get_constraintdef(pg_constraint.oid) AS definition
       FROM pg_constraint
       JOIN pg_class AS child_table
         ON child_table.oid = pg_constraint.conrelid
       JOIN pg_namespace AS child_namespace
         ON child_namespace.oid = child_table.relnamespace
      WHERE pg_constraint.contype = 'f'
        AND child_namespace.nspname = 'public'`,
  );

  assert.deepEqual(
    Object.fromEntries(result.rows.map((row) => [row.name, row.definition])),
    {
      account_erasure_deliveries_event_id_fkey:
        "FOREIGN KEY (event_id) REFERENCES account_erasure_events(id)",
      account_erasure_events_subject_id_fkey:
        "FOREIGN KEY (subject_id) REFERENCES users(id)",
      clauses_created_by_motion_id_fkey:
        "FOREIGN KEY (created_by_motion_id) REFERENCES motions(id)",
      clauses_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      clauses_parent_clause_id_fkey:
        "FOREIGN KEY (parent_clause_id) REFERENCES clauses(id)",
      delivery_attempts_motion_command_id_fkey:
        "FOREIGN KEY (motion_command_id) REFERENCES motion_commands(id)",
      delivery_attempts_erasure_event_id_fkey:
        "FOREIGN KEY (erasure_event_id) REFERENCES account_erasure_deliveries(event_id)",
      delivery_recovery_requests_motion_command_id_fkey:
        "FOREIGN KEY (motion_command_id) REFERENCES motion_commands(id)",
      delivery_recovery_requests_erasure_event_id_fkey:
        "FOREIGN KEY (erasure_event_id) REFERENCES account_erasure_deliveries(event_id)",
      invites_claimed_by_user_id_fkey:
        "FOREIGN KEY (claimed_by_user_id) REFERENCES users(id)",
      invites_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      invites_unit_id_fkey: "FOREIGN KEY (unit_id) REFERENCES units(id)",
      memberships_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      memberships_organization_id_unit_id_fkey:
        "FOREIGN KEY (organization_id, unit_id) REFERENCES units(organization_id, id)",
      memberships_unit_id_fkey:
        "FOREIGN KEY (unit_id) REFERENCES units(id)",
      memberships_user_id_fkey:
        "FOREIGN KEY (user_id) REFERENCES users(id)",
      motion_commands_motion_id_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motions(id)",
      motion_cancellation_requests_motion_id_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motions(id)",
      motion_decision_aggregates_motion_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motions(id)",
      motion_decision_aggregates_snapshot_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motion_roster_snapshots(motion_id)",
      motion_decision_aggregates_seal_fkey:
        "FOREIGN KEY (seal_command_id) REFERENCES motion_commands(id)",
      motion_roster_authorizations_roster_unit_id_fkey:
        "FOREIGN KEY (roster_unit_id) REFERENCES motion_roster_units(id)",
      motion_roster_authorizations_user_id_fkey:
        "FOREIGN KEY (user_id) REFERENCES users(id)",
      motion_roster_snapshots_motion_id_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motions(id)",
      motion_roster_snapshots_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      motion_roster_units_motion_id_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motion_roster_snapshots(motion_id)",
      motion_roster_units_unit_id_fkey:
        "FOREIGN KEY (unit_id) REFERENCES units(id)",
      motion_status_transitions_motion_id_fkey:
        "FOREIGN KEY (motion_id) REFERENCES motions(id)",
      motion_status_transitions_actor_user_id_fkey:
        "FOREIGN KEY (actor_user_id) REFERENCES users(id)",
      motions_attachment_id_fkey:
        "FOREIGN KEY (attachment_id) REFERENCES attachments(id)",
      motions_clause_id_fkey:
        "FOREIGN KEY (clause_id) REFERENCES clauses(id)",
      motions_cancelled_by_user_id_fkey:
        "FOREIGN KEY (cancelled_by_user_id) REFERENCES users(id)",
      motions_created_by_user_id_fkey:
        "FOREIGN KEY (created_by_user_id) REFERENCES users(id)",
      motions_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      notifications_recipient_membership_id_fkey:
        "FOREIGN KEY (recipient_membership_id) REFERENCES memberships(id)",
      organization_requests_requester_user_id_fkey:
        "FOREIGN KEY (requester_user_id) REFERENCES users(id)",
      organization_requests_reviewed_by_user_id_fkey:
        "FOREIGN KEY (reviewed_by_user_id) REFERENCES super_user(id)",
      organization_admins_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      organization_admins_user_id_fkey:
        "FOREIGN KEY (user_id) REFERENCES users(id)",
      proposal_reactions_membership_id_fkey:
        "FOREIGN KEY (membership_id) REFERENCES memberships(id)",
      proposal_reactions_proposal_id_fkey:
        "FOREIGN KEY (proposal_id) REFERENCES proposals(id)",
      proposals_archived_by_user_id_fkey:
        "FOREIGN KEY (archived_by_user_id) REFERENCES users(id)",
      proposals_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      proposals_submitted_by_membership_id_fkey:
        "FOREIGN KEY (submitted_by_membership_id) REFERENCES memberships(id)",
      refresh_tokens_user_id_fkey:
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
      units_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      publication_notice_same_motion:
        "FOREIGN KEY (publication_transition_id, publication_motion_id) REFERENCES motion_status_transitions(id, motion_id)",
    },
  );
});

test("migrated schema has exactly its expected publication indexes", async () => {
  const result = await pool.query(`
    SELECT index_class.relname AS name, table_class.relname AS table_name,
      access_method.amname AS method, i.indisunique AS unique,
      i.indisvalid AS valid, i.indisready AS ready,
      i.indnkeyatts::integer AS key_count, i.indnatts::integer AS attribute_count,
      ARRAY(SELECT pg_get_indexdef(i.indexrelid, position, true)
        FROM generate_series(1, i.indnatts) position) AS columns,
      pg_get_expr(i.indpred, i.indrelid) AS predicate
    FROM pg_index i
    JOIN pg_class index_class ON index_class.oid = i.indexrelid
    JOIN pg_class table_class ON table_class.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = table_class.relnamespace
    JOIN pg_am access_method ON access_method.oid = index_class.relam
    WHERE ns.nspname = 'public' AND starts_with(index_class.relname, 'publication_')
    ORDER BY index_class.relname
  `);
  const index = (name: string, table_name: string, columns: string[], unique: boolean, predicate: string | null) => ({
    name, table_name, columns, unique, predicate, method: "btree", valid: true,
    ready: true, key_count: columns.length, attribute_count: columns.length,
  });
  assert.deepEqual(result.rows, [
    index("publication_notice_membership_identity", "notifications", ["recipient_membership_id"], false, "(publication_transition_id IS NOT NULL)"),
    index("publication_notice_recipient_once", "notifications", ["publication_transition_id", "recipient_membership_id"], true, "(publication_transition_id IS NOT NULL)"),
    index("publication_transition_identity", "motion_status_transitions", ["id", "motion_id"], true, null),
    index("publication_transition_once", "motion_status_transitions", ["motion_id"], true, "(publication_format = 1)"),
  ]);
});

test("migrated schema preserves publication FK and unique-constraint enforcement modes", async () => {
  const result = await pool.query(`
    SELECT conname AS name, convalidated AS validated, condeferrable AS deferrable,
      condeferred AS deferred, confupdtype::text AS update_action,
      confdeltype::text AS delete_action, confmatchtype::text AS match_type,
      pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
      AND contype IN ('f', 'u') AND starts_with(conname, 'publication_')
    ORDER BY conname
  `);
  assert.deepEqual(result.rows, [
    { name: "publication_notice_same_motion", validated: true, deferrable: false, deferred: false,
      update_action: "a", delete_action: "a", match_type: "s",
      definition: "FOREIGN KEY (publication_transition_id, publication_motion_id) REFERENCES motion_status_transitions(id, motion_id)" },
    { name: "publication_transition_identity", validated: true, deferrable: false, deferred: false,
      update_action: " ", delete_action: " ", match_type: " ", definition: "UNIQUE (id, motion_id)" },
  ]);
});

test("migration defines the authentication lookup indexes", async () => {
  const expectedIndexNames = [
    "account_erasure_deliveries_status_next_attempt_event_id_idx",
    "account_erasure_events_subject_id_key",
    "delivery_attempts_motion_created_idx",
    "delivery_attempts_erasure_created_idx",
    "invites_email_idx",
    "invites_organization_id_email_pending_key",
    "invites_organization_id_status_idx",
    "invites_token_hash_key",
    "memberships_user_id_unit_id_active_key",
    "memberships_user_id_valid_to_idx",
    "motion_commands_motion_id_type_key",
    "motion_commands_status_next_attempt_id_idx",
    "motion_roster_authorizations_roster_unit_id_user_id_key",
    "motion_roster_authorizations_user_id_idx",
    "motion_roster_units_motion_id_unit_id_key",
    "motion_status_transitions_motion_id_id_idx",
    "organization_admins_user_id_idx",
    "organization_requests_pending_requester_key",
    "organization_requests_requester_user_id_status_idx",
    "organization_requests_status_idx",
    "refresh_tokens_expires_at_idx",
    "refresh_tokens_family_id_revoked_at_idx",
    "refresh_tokens_token_hash_key",
    "refresh_tokens_user_id_idx",
    "units_organization_id_number_key",
    "users_email_key",
  ];
  const result = await pool.query<{
    columns: string[];
    isUnique: boolean;
    name: string;
    tableName: string;
  }>(
    `SELECT index_class.relname AS name,
            table_class.relname AS "tableName",
            index_info.indisunique AS "isUnique",
            array_agg(attribute.attname::text ORDER BY key_column.ordinality) AS columns
       FROM pg_index AS index_info
       JOIN pg_class AS index_class
         ON index_class.oid = index_info.indexrelid
       JOIN pg_class AS table_class
         ON table_class.oid = index_info.indrelid
       JOIN pg_namespace AS index_namespace
         ON index_namespace.oid = index_class.relnamespace
       CROSS JOIN LATERAL unnest(index_info.indkey)
         WITH ORDINALITY AS key_column(attnum, ordinality)
       JOIN pg_attribute AS attribute
         ON attribute.attrelid = table_class.oid
        AND attribute.attnum = key_column.attnum
      WHERE index_namespace.nspname = 'public'
        AND index_class.relname = ANY($1::text[])
      GROUP BY index_class.relname, table_class.relname, index_info.indisunique
      ORDER BY index_class.relname`,
    [expectedIndexNames],
  );

  assert.deepEqual(
    Object.fromEntries(
      result.rows.map((row) => [
        row.name,
        {
          columns: row.columns,
          isUnique: row.isUnique,
          tableName: row.tableName,
        },
      ]),
    ),
    {
      account_erasure_deliveries_status_next_attempt_event_id_idx: {
        columns: ["status", "next_attempt_at", "event_id"],
        isUnique: false,
        tableName: "account_erasure_deliveries",
      },
      account_erasure_events_subject_id_key: {
        columns: ["subject_id"],
        isUnique: true,
        tableName: "account_erasure_events",
      },
      delivery_attempts_motion_created_idx: {
        columns: ["motion_command_id", "created_at"],
        isUnique: false,
        tableName: "delivery_attempts",
      },
      motion_status_transitions_motion_id_id_idx: {
        columns: ["motion_id", "id"],
        isUnique: false,
        tableName: "motion_status_transitions",
      },
      delivery_attempts_erasure_created_idx: {
        columns: ["erasure_event_id", "created_at"],
        isUnique: false,
        tableName: "delivery_attempts",
      },
      invites_email_idx: {
        columns: ["email"],
        isUnique: false,
        tableName: "invites",
      },
      invites_organization_id_email_pending_key: {
        columns: ["organization_id", "email"],
        isUnique: true,
        tableName: "invites",
      },
      invites_organization_id_status_idx: {
        columns: ["organization_id", "status"],
        isUnique: false,
        tableName: "invites",
      },
      invites_token_hash_key: {
        columns: ["token_hash"],
        isUnique: true,
        tableName: "invites",
      },
memberships_user_id_unit_id_active_key: {
        columns: ["user_id", "unit_id"],
        isUnique: true,
        tableName: "memberships",
      },
      memberships_user_id_valid_to_idx: {
        columns: ["user_id", "valid_to"],
        isUnique: false,
        tableName: "memberships",
      },
      motion_commands_motion_id_type_key: {
        columns: ["motion_id", "type"],
        isUnique: true,
        tableName: "motion_commands",
      },
      motion_commands_status_next_attempt_id_idx: {
        columns: ["status", "next_attempt_at", "id"],
        isUnique: false,
        tableName: "motion_commands",
      },
      motion_roster_authorizations_roster_unit_id_user_id_key: {
        columns: ["roster_unit_id", "user_id"],
        isUnique: true,
        tableName: "motion_roster_authorizations",
      },
      motion_roster_authorizations_user_id_idx: {
        columns: ["user_id"],
        isUnique: false,
        tableName: "motion_roster_authorizations",
      },
      motion_roster_units_motion_id_unit_id_key: {
        columns: ["motion_id", "unit_id"],
        isUnique: true,
        tableName: "motion_roster_units",
      },
      organization_admins_user_id_idx: {
        columns: ["user_id"],
        isUnique: false,
        tableName: "organization_admins",
      },
      organization_requests_pending_requester_key: {
        columns: ["requester_user_id"],
        isUnique: true,
        tableName: "organization_requests",
      },
      organization_requests_requester_user_id_status_idx: {
        columns: ["requester_user_id", "status"],
        isUnique: false,
        tableName: "organization_requests",
      },
      organization_requests_status_idx: {
        columns: ["status"],
        isUnique: false,
        tableName: "organization_requests",
      },
      refresh_tokens_expires_at_idx: {
        columns: ["expires_at"],
        isUnique: false,
        tableName: "refresh_tokens",
      },
      refresh_tokens_family_id_revoked_at_idx: {
        columns: ["family_id", "revoked_at"],
        isUnique: false,
        tableName: "refresh_tokens",
      },
      refresh_tokens_token_hash_key: {
        columns: ["token_hash"],
        isUnique: true,
        tableName: "refresh_tokens",
      },
      refresh_tokens_user_id_idx: {
        columns: ["user_id"],
        isUnique: false,
        tableName: "refresh_tokens",
      },
      units_organization_id_number_key: {
        columns: ["organization_id", "number"],
        isUnique: true,
        tableName: "units",
      },
      users_email_key: {
        columns: ["email"],
        isUnique: true,
        tableName: "users",
      },
    },
  );
});

test("authentication persistence enforces identity and token invariants", async () => {
  const client = await pool.connect();
  const userId = randomUUID();
  const familyId = randomUUID();
  const createdAt = new Date();
  const revokedAt = new Date(createdAt.getTime() + 1_000);
  const expiresAt = new Date(createdAt.getTime() + 60_000);
  const tokenHash = "a".repeat(64);

  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO users (id, email)
       VALUES ($1, $2), ($3, NULL), ($4, NULL)`,
      [userId, "resident@agora.test", randomUUID(), randomUUID()],
    );
    await client.query(
      `INSERT INTO refresh_tokens
         (id, user_id, family_id, token_hash, expires_at, revoked_at, created_at)
       VALUES ($1, $2, $3, $4, $5, NULL, $6),
              ($7, $2, $3, $8, $5, $9, $6)`,
      [
        randomUUID(),
        userId,
        familyId,
        tokenHash,
        expiresAt,
        createdAt,
        randomUUID(),
        "b".repeat(64),
        revokedAt,
      ],
    );

    await client.query("SAVEPOINT noncanonical_email");
    await assert.rejects(
      client.query("INSERT INTO users (id, email) VALUES ($1, $2)", [
        randomUUID(),
        "Resident@Agora.Test",
      ]),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23514",
          constraint: "users_email_canonical_check",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT noncanonical_email");

    await client.query("SAVEPOINT duplicate_email");
    await assert.rejects(
      client.query("INSERT INTO users (id, email) VALUES ($1, $2)", [
        randomUUID(),
        "resident@agora.test",
      ]),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23505",
          constraint: "users_email_key",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_email");

    await client.query("SAVEPOINT duplicate_token_hash");
    await assert.rejects(
      client.query(
        `INSERT INTO refresh_tokens
           (id, user_id, family_id, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), userId, randomUUID(), tokenHash, expiresAt, createdAt],
      ),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23505",
          constraint: "refresh_tokens_token_hash_key",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_token_hash");

    await client.query("SAVEPOINT missing_token_hash");
    await assert.rejects(
      client.query(
        `INSERT INTO refresh_tokens
           (id, user_id, family_id, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), userId, randomUUID(), expiresAt, createdAt],
      ),
      (error: unknown) =>
        isDatabaseError(error, { code: "23502", column: "token_hash" }),
    );
    await client.query("ROLLBACK TO SAVEPOINT missing_token_hash");

    await client.query("SAVEPOINT missing_user");
    await assert.rejects(
      client.query(
        `INSERT INTO refresh_tokens
           (id, user_id, family_id, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          "c".repeat(64),
          expiresAt,
          createdAt,
        ],
      ),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "refresh_tokens_user_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT missing_user");
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});

test("hard deletion cascades only refresh credentials", async () => {
  const client = await pool.connect();
  const credentialOnlyUserId = randomUUID();
  const retainedUserId = randomUUID();
  const createdAt = new Date();
  const organizationId = randomUUID();

  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO users (id, email)
       VALUES ($1, $2), ($3, $4)`,
      [
        credentialOnlyUserId,
        `cascade-${credentialOnlyUserId}@example.com`,
        retainedUserId,
        `retained-${retainedUserId}@example.com`,
      ],
    );
    await client.query(
      `INSERT INTO refresh_tokens
         (id, user_id, family_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        randomUUID(),
        credentialOnlyUserId,
        randomUUID(),
        "d".repeat(64),
        new Date(createdAt.getTime() + 60_000),
        createdAt,
      ],
    );
    await client.query(
      `INSERT INTO organizations (id, name) VALUES ($1, 'Retained fixture')`,
      [organizationId],
    );
    await client.query(
      `INSERT INTO memberships (id, user_id, organization_id, type)
       VALUES ($1, $2, $3, 'TENANT')`,
      [randomUUID(), retainedUserId, organizationId],
    );

    await client.query("DELETE FROM users WHERE id = $1", [
      credentialOnlyUserId,
    ]);
    const remainingTokens = await client.query<{ count: number }>(
      `SELECT count(*)::integer AS count
       FROM refresh_tokens
       WHERE user_id = $1`,
      [credentialOnlyUserId],
    );
    assert.equal(remainingTokens.rows[0].count, 0);

    await client.query("SAVEPOINT retained_relationship");
    await assert.rejects(
      client.query("DELETE FROM users WHERE id = $1", [retainedUserId]),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "memberships_user_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT retained_relationship");
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});

test("membership unit and organization must be consistent", async () => {
  const client = await pool.connect();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const unitId = randomUUID();
  const userId = randomUUID();

  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO organizations (id, name)
       VALUES ($1, 'Organization A'), ($2, 'Organization B')`,
      [organizationId, otherOrganizationId],
    );
    await client.query("INSERT INTO users (id) VALUES ($1)", [userId]);
    const otherUserId = randomUUID();
    await client.query("INSERT INTO users (id) VALUES ($1)", [otherUserId]);
    await client.query(
      `INSERT INTO units (id, organization_id, number)
       VALUES ($1, $2, '3B')`,
      [unitId, organizationId],
    );

    await client.query(
      `INSERT INTO memberships (id, user_id, organization_id, unit_id, type)
       VALUES ($1, $2, $3, $4, 'TENANT')`,
      [randomUUID(), userId, organizationId, unitId],
    );

    await client.query("SAVEPOINT mismatched_organization");
    await assert.rejects(
      client.query(
        `INSERT INTO memberships (id, user_id, organization_id, unit_id, type)
         VALUES ($1, $2, $3, $4, 'TENANT')`,
        [randomUUID(), otherUserId, otherOrganizationId, unitId],
      ),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "memberships_organization_id_unit_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT mismatched_organization");

    await client.query("SAVEPOINT missing_unit");
    await assert.rejects(
      client.query(
        `INSERT INTO memberships (id, user_id, unit_id, type)
         VALUES ($1, $2, $3, 'TENANT')`,
        [randomUUID(), userId, randomUUID()],
      ),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "memberships_unit_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT missing_unit");
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});
