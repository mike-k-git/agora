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

after(async () => {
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

test("migration matches the approved tables, columns, keys, and types", async () => {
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
    assert.equal(column.columnDefault, null);
    assert.equal(column.isNullable, column.columnName === "id" ? "NO" : "YES");

    if (column.typeName === "varchar") {
      assert.equal(column.characterMaximumLength, 255);
    }
    if (column.typeName === "timestamptz") {
      assert.equal(column.datetimePrecision, 6);
    }
    if (column.typeName === "numeric") {
      assert.equal(column.numericPrecision, null);
      assert.equal(column.numericScale, null);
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
    Object.keys(expectedColumnSpecs)
      .sort()
      .map((table) => `${table}.id`),
  );
});

test("migration defines the required enum values", async () => {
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

  assert.deepEqual(actualEnums, {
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

test("migration defines the approved foreign-key relationships", async () => {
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
      clauses_created_by_motion_id_fkey:
        "FOREIGN KEY (created_by_motion_id) REFERENCES motions(id)",
      clauses_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      clauses_parent_clause_id_fkey:
        "FOREIGN KEY (parent_clause_id) REFERENCES clauses(id)",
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
      motions_attachment_id_fkey:
        "FOREIGN KEY (attachment_id) REFERENCES attachments(id)",
      motions_clause_id_fkey:
        "FOREIGN KEY (clause_id) REFERENCES clauses(id)",
      motions_created_by_user_id_fkey:
        "FOREIGN KEY (created_by_user_id) REFERENCES users(id)",
      motions_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
      notifications_recipient_membership_id_fkey:
        "FOREIGN KEY (recipient_membership_id) REFERENCES memberships(id)",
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
        "FOREIGN KEY (user_id) REFERENCES users(id)",
      units_organization_id_fkey:
        "FOREIGN KEY (organization_id) REFERENCES organizations(id)",
    },
  );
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
    await client.query(
      `INSERT INTO units (id, organization_id, number)
       VALUES ($1, $2, '3B')`,
      [unitId, organizationId],
    );

    await client.query(
      `INSERT INTO memberships (id, user_id, organization_id, unit_id)
       VALUES ($1, $2, $3, $4)`,
      [randomUUID(), userId, organizationId, unitId],
    );

    await client.query("SAVEPOINT mismatched_organization");
    await assert.rejects(
      client.query(
        `INSERT INTO memberships (id, user_id, organization_id, unit_id)
         VALUES ($1, $2, $3, $4)`,
        [randomUUID(), userId, otherOrganizationId, unitId],
      ),
      (error: unknown) => {
        if (typeof error !== "object" || error === null) {
          return false;
        }

        const databaseError = error as {
          code?: string;
          constraint?: string;
        };

        return (
          databaseError.code === "23503" &&
          databaseError.constraint ===
            "memberships_organization_id_unit_id_fkey"
        );
      },
    );
    await client.query("ROLLBACK TO SAVEPOINT mismatched_organization");

    await client.query("SAVEPOINT missing_unit");
    await assert.rejects(
      client.query(
        `INSERT INTO memberships (id, user_id, unit_id)
         VALUES ($1, $2, $3)`,
        [randomUUID(), userId, randomUUID()],
      ),
      (error: unknown) => {
        if (typeof error !== "object" || error === null) {
          return false;
        }

        const databaseError = error as {
          code?: string;
          constraint?: string;
        };

        return (
          databaseError.code === "23503" &&
          databaseError.constraint === "memberships_unit_id_fkey"
        );
      },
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
