import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await pool.end();
});

const expectedColumnSpecs: Record<string, string> = {
  attachments:
    "id:uuid filename:varchar mime_type:varchar storage_key:varchar " +
    "created_at:timestamptz",
  clauses:
    "id:uuid organization_id:uuid clause_number:varchar title:varchar " +
    "content:text version:int4 parent_clause_id:uuid status:clause_status " +
    "valid_from:timestamptz valid_to:timestamptz created_by_motion_id:uuid " +
    "created_at:timestamptz updated_at:timestamptz",
  invites: "id:uuid email:varchar organization_id:uuid unit_id:uuid",
  memberships:
    "id:uuid user_id:uuid organization_id:uuid unit_id:uuid type:varchar " +
    "valid_from:timestamptz valid_to:timestamptz created_at:timestamptz " +
    "updated_at:timestamptz",
  motions:
    "id:uuid organization_id:uuid title:varchar description:text " +
    "status:motion_status vote_type:vote_type quorum_threshold:numeric " +
    "passing_threshold:numeric opens_at:timestamptz closes_at:timestamptz " +
    "created_by_user_id:uuid clause_id:uuid proposed_clause:text " +
    "attachment_id:uuid created_at:timestamptz updated_at:timestamptz",
  notifications:
    "id:uuid recipient_membership_id:uuid type:varchar title:varchar " +
    "message:text payload:jsonb read_at:timestamptz created_at:timestamptz",
  organization_admins:
    "id:uuid user_id:uuid organization_id:uuid created_at:timestamptz",
  organizations:
    "id:uuid name:varchar created_at:timestamptz updated_at:timestamptz",
  proposal_reactions:
    "id:uuid proposal_id:uuid membership_id:uuid reaction:bool " +
    "created_at:timestamptz updated_at:timestamptz",
  proposals:
    "id:uuid organization_id:uuid submitted_by_membership_id:uuid " +
    "title:varchar description:text status:proposal_status " +
    "archive_reason:text archived_by_user_id:uuid created_at:timestamptz " +
    "updated_at:timestamptz",
  refresh_tokens:
    "id:uuid user_id:uuid token_hash:varchar expires_at:timestamptz " +
    "revoked_at:timestamptz created_at:timestamptz",
  super_user: "id:uuid",
  units:
    "id:uuid organization_id:uuid name:varchar number:varchar " +
    "created_at:timestamptz updated_at:timestamptz",
  users:
    "id:uuid email:varchar first_name:varchar last_name:varchar " +
    "password_hash:varchar oauth_provider:varchar oauth_subject:varchar " +
    "totp_secret:varchar created_at:timestamptz updated_at:timestamptz",
};

const expectedColumns = Object.entries(expectedColumnSpecs)
  .flatMap(([table, columns]) =>
    columns.split(" ").map((column) => `${table}.${column}`),
  )
  .sort();

describe("Core database schema", () => {
  it("matches the diagram's tables, columns, keys, and corrected types", async () => {
    const columns = await pool.query<{
      columnName: string;
      tableName: string;
      typeName: string;
    }>(
      `SELECT columns.table_name AS "tableName",
              columns.column_name AS "columnName",
              columns.udt_name AS "typeName"
         FROM information_schema.columns
         JOIN information_schema.tables
           ON tables.table_schema = columns.table_schema
          AND tables.table_name = columns.table_name
        WHERE columns.table_schema = 'public'
          AND tables.table_type = 'BASE TABLE'`,
    );

    expect(
      columns.rows
        .map(
          (row) => `${row.tableName}.${row.columnName}:${row.typeName}`,
        )
        .sort(),
    ).toEqual(expectedColumns);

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
        ORDER BY key_column_usage.table_name`,
    );

    expect(
      primaryKeys.rows.map((row) => `${row.tableName}.${row.columnName}`),
    ).toEqual(
      Object.keys(expectedColumnSpecs)
        .sort()
        .map((table) => `${table}.id`),
    );
  });

  it("defines the required enum values", async () => {
    const result = await pool.query<{ name: string; value: string }>(
      `SELECT pg_type.typname AS name, pg_enum.enumlabel AS value
         FROM pg_enum
         JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
        WHERE pg_type.typname = ANY($1::text[])
        ORDER BY pg_type.typname, pg_enum.enumsortorder`,
      [["clause_status", "motion_status", "proposal_status", "vote_type"]],
    );
    const actualEnums: Record<string, string[]> = {};

    for (const row of result.rows) {
      (actualEnums[row.name] ??= []).push(row.value);
    }

    expect(actualEnums).toEqual({
      clause_status: ["ACTIVE", "SUPERSEDED", "REPEALED"],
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
      vote_type: ["TENANT_VOTING", "OWNER_VOTING"],
    });
  });

  it("matches the diagram's foreign-key relationships", async () => {
    const result = await pool.query<{
      childColumn: string;
      childTable: string;
      parentColumn: string;
      parentTable: string;
    }>(
      `SELECT child_table.relname AS "childTable",
              child_column.attname AS "childColumn",
              parent_table.relname AS "parentTable",
              parent_column.attname AS "parentColumn"
         FROM pg_constraint
         JOIN pg_class AS child_table
           ON child_table.oid = pg_constraint.conrelid
         JOIN pg_namespace AS child_namespace
           ON child_namespace.oid = child_table.relnamespace
         JOIN pg_class AS parent_table
           ON parent_table.oid = pg_constraint.confrelid
         JOIN LATERAL unnest(pg_constraint.conkey) WITH ORDINALITY
           AS child_key(attnum, position) ON TRUE
         JOIN LATERAL unnest(pg_constraint.confkey) WITH ORDINALITY
           AS parent_key(attnum, position)
           ON parent_key.position = child_key.position
         JOIN pg_attribute AS child_column
           ON child_column.attrelid = child_table.oid
          AND child_column.attnum = child_key.attnum
         JOIN pg_attribute AS parent_column
           ON parent_column.attrelid = parent_table.oid
          AND parent_column.attnum = parent_key.attnum
        WHERE pg_constraint.contype = 'f'
          AND child_namespace.nspname = 'public'`,
    );
    const relationships = result.rows
      .map(
        (row) =>
          `${row.childTable}.${row.childColumn}->${row.parentTable}.${row.parentColumn}`,
      )
      .sort();

    expect(relationships).toEqual(
      [
        "clauses.created_by_motion_id->motions.id",
        "clauses.organization_id->organizations.id",
        "clauses.parent_clause_id->clauses.id",
        "invites.organization_id->organizations.id",
        "invites.unit_id->units.id",
        "memberships.organization_id->organizations.id",
        "memberships.unit_id->units.id",
        "memberships.user_id->users.id",
        "motions.attachment_id->attachments.id",
        "motions.clause_id->clauses.id",
        "motions.created_by_user_id->users.id",
        "motions.organization_id->organizations.id",
        "notifications.recipient_membership_id->memberships.id",
        "organization_admins.organization_id->organizations.id",
        "organization_admins.user_id->users.id",
        "proposal_reactions.membership_id->memberships.id",
        "proposal_reactions.proposal_id->proposals.id",
        "proposals.archived_by_user_id->users.id",
        "proposals.organization_id->organizations.id",
        "proposals.submitted_by_membership_id->memberships.id",
        "refresh_tokens.user_id->users.id",
        "units.organization_id->organizations.id",
      ].sort(),
    );
  });
});
