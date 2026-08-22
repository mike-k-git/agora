import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { Pool, type PoolClient } from "pg";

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

function isDatabaseError(
  error: unknown,
  expected: { code: string; constraint?: string },
): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const databaseError = error as { code?: string; constraint?: string };

  return (
    databaseError.code === expected.code &&
    (expected.constraint === undefined ||
      databaseError.constraint === expected.constraint)
  );
}

async function seedOrganization(client: Pool | PoolClient, id: string): Promise<void> {
  await client.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [
    id,
    "Atlas Tower",
  ]);
}

async function seedUser(client: Pool | PoolClient, id: string): Promise<void> {
  await client.query("INSERT INTO users (id) VALUES ($1)", [id]);
}

test("a unit number must be unique within an organization", async () => {
  const client = await pool.connect();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const unitId = randomUUID();

  try {
    await client.query("BEGIN");
    await seedOrganization(client, organizationId);
    await seedOrganization(client, otherOrganizationId);
    await client.query(
      `INSERT INTO units (id, organization_id, number, name)
       VALUES ($1, $2, '3B', 'Blue')`,
      [unitId, organizationId],
    );

    await client.query("SAVEPOINT duplicate_number");
    await assert.rejects(
      client.query(
        `INSERT INTO units (id, organization_id, number)
         VALUES ($1, $2, '3B')`,
        [randomUUID(), organizationId],
      ),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23505",
          constraint: "units_organization_id_number_key",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_number");

    await client.query(
      `INSERT INTO units (id, organization_id, number)
       VALUES ($1, $2, '3B')`,
      [randomUUID(), otherOrganizationId],
    );

    await client.query(
      `INSERT INTO units (id, organization_id, number, name)
       VALUES ($1, $2, NULL, 'Undefined 1'), ($3, $2, NULL, 'Undefined 2')`,
      [randomUUID(), organizationId, randomUUID()],
    );
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});

test("referenced units cannot be deleted", async () => {
  const client = await pool.connect();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  const membershipUnitId = randomUUID();
  const inviteUnitId = randomUUID();

  try {
    await client.query("BEGIN");
    await seedOrganization(client, organizationId);
    await client.query(
      `INSERT INTO units (id, organization_id, number)
       VALUES ($1, $2, '3B'), ($3, $2, '4A'), ($4, $2, '5C')`,
      [unitId, organizationId, membershipUnitId, inviteUnitId],
    );
    const userId = randomUUID();
    await seedUser(client, userId);
    await client.query(
      `INSERT INTO memberships (id, user_id, organization_id, unit_id, type)
       VALUES ($1, $2, $3, $4, 'TENANT')`,
      [randomUUID(), userId, organizationId, membershipUnitId],
    );
    await client.query(
      `INSERT INTO invites (id, email, organization_id, unit_id, role, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, 'TENANT', $5, $6)`,
      [
        randomUUID(),
        "resident@agora.test",
        organizationId,
        inviteUnitId,
        "a".repeat(64),
        new Date(Date.now() + 3_600_000),
      ],
    );

    await client.query("SAVEPOINT membership_referenced");
    await assert.rejects(
      client.query("DELETE FROM units WHERE id = $1", [membershipUnitId]),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "memberships_unit_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT membership_referenced");

    await client.query("SAVEPOINT invite_referenced");
    await assert.rejects(
      client.query("DELETE FROM units WHERE id = $1", [inviteUnitId]),
      (error: unknown) =>
        isDatabaseError(error, {
          code: "23503",
          constraint: "invites_unit_id_fkey",
        }),
    );
    await client.query("ROLLBACK TO SAVEPOINT invite_referenced");

    const deleted = await client.query("DELETE FROM units WHERE id = $1", [
      unitId,
    ]);
    assert.equal(deleted.rowCount, 1);
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});